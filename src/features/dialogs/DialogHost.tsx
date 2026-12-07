import { useActiveTab } from '../../store/documents/selectors';
import { useUiStore } from '../../store/ui';
import { CompressDialog } from './CompressDialog';
import { ImagesToPdfDialog, PdfToImagesDialog } from './ConvertDialogs';
import { HeaderFooterDialog, WatermarkDialog } from './DecorationDialogs';
import { LinkDialog, MetadataDialog, RecoveryDialog } from './DocumentDialogs';
import { LeakGuardDialog } from './LeakGuardDialog';
import { OpenUrlDialog } from './OpenUrlDialog';
import { MergeDialog, SplitDialog } from './OrganizeDialogs';
import { PasswordDialog } from './PasswordDialog';
import { SettingsDialog } from './SettingsDialog';
import { SignatureVaultDialog } from './SignatureVaultDialog';
import { TaskProgressDialog } from './TaskProgressDialog';

/** UI 스토어의 dialog 상태에 따라 대화상자를 하나만 띄운다 (+ 작업 진행 대화상자) */
export function DialogHost() {
  const dialog = useUiStore((s) => s.dialog);
  const tab = useActiveTab();
  const readyTab = tab?.status.kind === 'ready' ? tab : null;

  let content = null;
  switch (dialog?.id) {
    case 'openUrl':
      content = <OpenUrlDialog />;
      break;
    case 'password':
      content = <PasswordDialog fileName={dialog.fileName} retry={dialog.retry} />;
      break;
    case 'imagesToPdf':
      content = <ImagesToPdfDialog />;
      break;
    case 'merge':
      content = readyTab && <MergeDialog tab={readyTab} />;
      break;
    case 'split':
      content = readyTab && <SplitDialog tab={readyTab} />;
      break;
    case 'watermark':
      content = readyTab && <WatermarkDialog tab={readyTab} />;
      break;
    case 'headerFooter':
      content = readyTab && <HeaderFooterDialog key={dialog.preset ?? 'plain'} tab={readyTab} {...(dialog.preset ? { preset: dialog.preset } : {})} />;
      break;
    case 'pdfToImages':
      content = readyTab && <PdfToImagesDialog tab={readyTab} />;
      break;
    case 'signatureVault':
      content = <SignatureVaultDialog initialMode={dialog.mode ?? 'vault'} />;
      break;
    case 'link':
      content = readyTab && <LinkDialog key={dialog.annotationId ?? 'none'} tab={readyTab} annotationId={dialog.annotationId} />;
      break;
    case 'metadata':
      content = readyTab && <MetadataDialog tab={readyTab} />;
      break;
    case 'recovery':
      content = <RecoveryDialog sessionIds={dialog.sessionIds} />;
      break;
    case 'leakGuard':
      content = <LeakGuardDialog tabId={dialog.tabId} then={dialog.then} occurrences={dialog.occurrences} />;
      break;
    case 'compress':
      content = readyTab && <CompressDialog key={readyTab.id} tab={readyTab} />;
      break;
    case 'settings':
      content = <SettingsDialog section={dialog.section} />;
      break;
    default:
      // 나머지 대화상자는 이후 Phase에서 추가
      content = null;
  }

  return (
    <>
      {content}
      <TaskProgressDialog />
    </>
  );
}
