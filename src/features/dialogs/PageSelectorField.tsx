import { useState } from 'react';
import { Field, Segmented, TextInput } from '../../components/ui/form';
import { parsePageExpression } from '../../lib/pages/selector';
import type { PageId } from '../../types/brand';
import type { PageSelector } from '../../types/document';

type Mode = PageSelector['kind'];

/** 적용 페이지 선택: 전체 / 홀수 / 짝수 / 선택한 페이지 / 범위 */
export function PageSelectorField({
  value,
  onChange,
  pageCount,
  selectedPageIds,
  label = '적용 페이지',
}: {
  value: PageSelector;
  onChange: (value: PageSelector) => void;
  pageCount: number;
  selectedPageIds: readonly PageId[];
  label?: string;
}) {
  const [expr, setExpr] = useState(value.kind === 'expr' ? value.expr : `1-${pageCount}`);
  const parsed = value.kind === 'expr' ? parsePageExpression(value.expr, pageCount) : null;
  const options: { value: Mode; label: string; disabled?: boolean }[] = [
    { value: 'all', label: '전체' },
    { value: 'odd', label: '홀수' },
    { value: 'even', label: '짝수' },
    { value: 'ids', label: `선택한 ${selectedPageIds.length}쪽`, disabled: selectedPageIds.length === 0 },
    { value: 'expr', label: '범위' },
  ];

  return (
    <Field label={label} error={parsed && !parsed.ok ? parsed.error : null}>
      <Segmented
        value={value.kind}
        options={options}
        onChange={(mode) => {
          if (mode === 'ids') onChange({ kind: 'ids', pageIds: [...selectedPageIds] });
          else if (mode === 'expr') onChange({ kind: 'expr', expr });
          else onChange({ kind: mode });
        }}
      />
      {value.kind === 'expr' && (
        <TextInput
          className="mt-2"
          value={expr}
          placeholder="예: 1-3, 5, 8-"
          onChange={(event) => {
            setExpr(event.target.value);
            onChange({ kind: 'expr', expr: event.target.value });
          }}
        />
      )}
    </Field>
  );
}
