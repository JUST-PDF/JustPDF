import { useUiStore } from '../../store/ui';
import { OpenUrlDialog } from './OpenUrlDialog';
import { PasswordDialog } from './PasswordDialog';

/** UI 스토어의 dialog 상태에 따라 대화상자를 하나만 띄운다 */
export function DialogHost() {
  const dialog = useUiStore((s) => s.dialog);
  if (!dialog) return null;
  switch (dialog.id) {
    case 'openUrl':
      return <OpenUrlDialog />;
    case 'password':
      return <PasswordDialog fileName={dialog.fileName} retry={dialog.retry} />;
    default:
      // 나머지 대화상자는 이후 Phase에서 추가
      return null;
  }
}
