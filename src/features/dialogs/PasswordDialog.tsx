import { Lock } from 'lucide-react';
import { useState } from 'react';
import { Dialog } from '../../components/ui/Dialog';
import { TextButton } from '../../components/ui/buttons';
import { resolvePassword } from '../../services/pdf/passwordBroker';

export function PasswordDialog({ fileName, retry }: { fileName: string; retry: boolean }) {
  const [password, setPassword] = useState('');
  const cancel = () => resolvePassword(null);

  return (
    <Dialog
      title="비밀번호가 필요한 문서"
      onClose={cancel}
      footer={
        <>
          <TextButton onClick={cancel}>취소</TextButton>
          <TextButton variant="primary" disabled={password.length === 0} onClick={() => resolvePassword(password)}>
            열기
          </TextButton>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (password.length > 0) resolvePassword(password);
        }}
      >
        <p className="mb-2 flex items-center gap-1.5 text-sm">
          <Lock className="size-4 text-accent" />
          <span className="truncate font-medium">{fileName}</span>
        </p>
        {retry && <p className="mb-2 text-xs text-red-600">비밀번호가 올바르지 않습니다. 다시 입력하세요.</p>}
        <input
          type="password"
          autoComplete="off"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className="h-9 w-full rounded-md border border-line bg-panel px-2.5 text-sm outline-none focus:border-accent"
          placeholder="문서 열기 비밀번호"
        />
        <p className="mt-2 text-[11px] text-fg-muted">
          비밀번호는 이 문서를 여는 데에만 쓰이며 저장되지 않습니다. 암호화된 PDF는 편집 내용을 그대로 저장할 수 없어
          저장 시 래스터 PDF로만 내보낼 수 있습니다 (Phase 4).
        </p>
      </form>
    </Dialog>
  );
}
