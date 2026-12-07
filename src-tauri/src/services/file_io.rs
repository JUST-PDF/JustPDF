//! 파일 읽기·쓰기 (동기 함수 — 명령에서 spawn_blocking으로 부른다)
//!
//! 쓰기는 항상 "같은 폴더의 임시 파일 → fsync → 이름 바꾸기(교체)"로 한다.
//! 저장 도중 앱이 죽거나 디스크가 가득 차도 원본 PDF가 반쯤 쓰인 채로 남지 않는다.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::{CommandError, ErrorKind};

/// 한 번에 메모리로 읽는 파일 크기 상한 (웹 다운로드 상한과 같은 512 MiB)
pub const MAX_READ_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    pub path: String,
    pub name: String,
    pub size: u64,
    /// 마지막 수정 시각 (Unix ms)
    pub modified_ms: Option<u64>,
}

pub fn file_name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string_lossy().into_owned())
}

pub fn stat(path: &Path) -> Result<FileInfo, CommandError> {
    let meta = fs::metadata(path).map_err(|e| CommandError::from_io(&e, "파일 정보를 읽"))?;
    if !meta.is_file() {
        return Err(CommandError::new(ErrorKind::NotFound, "파일이 아닙니다."));
    }
    Ok(FileInfo {
        path: path.to_string_lossy().into_owned(),
        name: file_name_of(path),
        size: meta.len(),
        modified_ms: meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64),
    })
}

pub fn read(path: &Path) -> Result<Vec<u8>, CommandError> {
    let meta = fs::metadata(path).map_err(|e| CommandError::from_io(&e, "파일을 읽"))?;
    if meta.len() > MAX_READ_BYTES {
        return Err(CommandError::new(ErrorKind::TooLarge, format!("파일이 최대 크기({}MB)를 넘습니다.", MAX_READ_BYTES / 1024 / 1024)));
    }
    fs::read(path).map_err(|e| CommandError::from_io(&e, "파일을 읽"))
}

/// 같은 폴더에 숨은 임시 파일 이름 (다른 저장과 겹치지 않게 pid + 시각)
fn temp_path_for(target: &Path) -> Result<PathBuf, CommandError> {
    let dir = target.parent().ok_or_else(|| CommandError::new(ErrorKind::Io, "저장할 폴더를 알 수 없습니다."))?;
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
    Ok(dir.join(format!(".{}.{}-{nanos}.pdfstudio-tmp", file_name_of(target), std::process::id())))
}

/// 임시 파일을 대상 경로로 교체. 실패하면 읽기 전용인지 잠겼는지 구분해 알려 준다
fn replace(temp: &Path, target: &Path) -> Result<(), CommandError> {
    if let Err(error) = fs::rename(temp, target) {
        let _ = fs::remove_file(temp);
        if error.kind() == std::io::ErrorKind::PermissionDenied {
            let readonly = fs::metadata(target).map(|m| m.permissions().readonly()).unwrap_or(false);
            if !readonly {
                // Windows: 다른 프로그램(PDF 뷰어 등)이 열어 둔 파일은 교체가 ACCESS_DENIED로 실패한다
                return Err(CommandError::new(
                    ErrorKind::Locked,
                    "다른 프로그램이 파일을 사용 중이라 저장하지 못했습니다. 그 프로그램에서 파일을 닫고 다시 저장하세요.",
                ));
            }
            return Err(CommandError::new(ErrorKind::Forbidden, "읽기 전용 파일이라 저장하지 못했습니다. 다른 이름으로 저장하세요."));
        }
        return Err(CommandError::from_io(&error, "저장"));
    }
    Ok(())
}

pub fn write_atomic(target: &Path, bytes: &[u8]) -> Result<FileInfo, CommandError> {
    let temp = temp_path_for(target)?;
    let written = (|| -> std::io::Result<()> {
        let mut file = File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if let Err(error) = written {
        let _ = fs::remove_file(&temp);
        return Err(CommandError::from_io(&error, "저장"));
    }
    replace(&temp, target)?;
    stat(target)
}

/// 조각 단위 저장 (ZIP·대용량 PDF) — 다 쓰면 finish로 교체, 중간에 실패·취소하면 임시 파일을 지운다
pub struct StreamWriter {
    file: Option<File>,
    temp: PathBuf,
    target: PathBuf,
    written: u64,
}

impl StreamWriter {
    pub fn create(target: &Path) -> Result<Self, CommandError> {
        let temp = temp_path_for(target)?;
        let file = File::create(&temp).map_err(|e| CommandError::from_io(&e, "저장 파일을 만들"))?;
        Ok(Self { file: Some(file), temp, target: target.to_path_buf(), written: 0 })
    }

    pub fn write(&mut self, chunk: &[u8]) -> Result<(), CommandError> {
        let file = self.file.as_mut().ok_or_else(|| CommandError::new(ErrorKind::Io, "이미 닫힌 저장입니다."))?;
        file.write_all(chunk).map_err(|e| CommandError::from_io(&e, "저장"))?;
        self.written += chunk.len() as u64;
        Ok(())
    }

    pub fn finish(mut self) -> Result<FileInfo, CommandError> {
        let file = self.file.take().ok_or_else(|| CommandError::new(ErrorKind::Io, "이미 닫힌 저장입니다."))?;
        if let Err(error) = file.sync_all() {
            drop(file);
            let _ = fs::remove_file(&self.temp);
            return Err(CommandError::from_io(&error, "저장"));
        }
        drop(file);
        replace(&self.temp, &self.target)?;
        stat(&self.target)
    }

    pub fn written(&self) -> u64 {
        self.written
    }
}

impl Drop for StreamWriter {
    fn drop(&mut self) {
        // finish하지 않고 버려지면(취소·오류·웹뷰 새로고침) 부분 파일을 남기지 않는다
        if self.file.take().is_some() {
            let _ = fs::remove_file(&self.temp);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leftovers(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".pdfstudio-tmp"))
            .collect()
    }

    #[test]
    fn atomic_write_replaces_existing_file_and_leaves_no_temp() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("문서.pdf");
        fs::write(&target, b"old content").unwrap();
        let info = write_atomic(&target, b"%PDF-1.7 new").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"%PDF-1.7 new");
        assert_eq!(info.name, "문서.pdf");
        assert_eq!(info.size, 12);
        assert!(leftovers(dir.path()).is_empty());
    }

    #[test]
    fn readonly_target_reports_forbidden_and_keeps_original() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("ro.pdf");
        fs::write(&target, b"original").unwrap();
        let mut perms = fs::metadata(&target).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&target, perms.clone()).unwrap();
        let error = write_atomic(&target, b"new").unwrap_err();
        assert_eq!(error.kind, ErrorKind::Forbidden, "{}", error.message);
        assert_eq!(fs::read(&target).unwrap(), b"original");
        assert!(leftovers(dir.path()).is_empty());
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        fs::set_permissions(&target, perms).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn file_locked_by_another_program_reports_locked() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("open-elsewhere.pdf");
        fs::write(&target, b"original").unwrap();
        // 다른 뷰어처럼 공유 모드 없이(삭제·이름 바꾸기 금지) 열어 둔다
        let _held = fs::OpenOptions::new().read(true).share_mode(0).open(&target).unwrap();
        let error = write_atomic(&target, b"new").unwrap_err();
        assert!(matches!(error.kind, ErrorKind::Locked), "{:?} {}", error.kind, error.message);
        assert!(leftovers(dir.path()).is_empty());
    }

    #[test]
    fn stream_writer_commits_on_finish_and_cleans_up_on_drop() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("big.zip");
        let mut writer = StreamWriter::create(&target).unwrap();
        writer.write(b"PK").unwrap();
        writer.write(b"\x03\x04rest").unwrap();
        assert!(!target.exists(), "끝나기 전에는 대상 파일이 생기지 않는다");
        let info = writer.finish().unwrap();
        assert_eq!(info.size, 8);
        assert_eq!(fs::read(&target).unwrap(), b"PK\x03\x04rest");

        let aborted = dir.path().join("aborted.zip");
        {
            let mut writer = StreamWriter::create(&aborted).unwrap();
            writer.write(b"partial").unwrap();
        }
        assert!(!aborted.exists());
        assert!(leftovers(dir.path()).is_empty());
    }
}
