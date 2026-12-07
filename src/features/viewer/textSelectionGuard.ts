/**
 * 본문 텍스트 드래그 선택 보호 (pdf.js 뷰어 TextLayerBuilder의 'selecting' 처리를 옮겨 옴, Apache-2.0 © Mozilla)
 *
 * 문제: 드래그하는 동안 포인터가 글자 사이 빈 곳이나 주석(SVG) 위를 지나면, 브라우저는 그 지점에서 가장 가까운
 *       선택 위치를 찾다가 선택을 문서 끝까지 늘려 버린다. 그대로 '굵게' 등을 누르면 의도하지 않은 줄까지 바뀐다.
 * 처리: 1) 텍스트 레이어 안에서 드래그를 시작하면 그 레이어에 .selecting을 붙여, 맨 끝의 .endOfContent(선택 불가)가
 *          레이어 전체를 덮게 한다 → 빈 곳을 지나도 선택이 튀지 않는다 (CSS: pdfjs-layers.css)
 *       2) 드래그 동안 뷰어에 .text-selecting을 붙여 주석 레이어가 포인터를 받지 않게 한다 (CSS: index.css)
 */
export function installTextSelectionGuard(root: HTMLElement): () => void {
  let active: HTMLElement | null = null;

  const end = () => {
    if (!active) return;
    active.classList.remove('selecting');
    root.classList.remove('text-selecting');
    active = null;
  };
  const begin = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    const layer = target?.closest('.textLayer');
    if (!(layer instanceof HTMLElement) || !root.contains(layer)) return;
    end();
    active = layer;
    layer.classList.add('selecting');
    root.classList.add('text-selecting');
  };

  root.addEventListener('pointerdown', begin, true);
  document.addEventListener('pointerup', end, true);
  document.addEventListener('pointercancel', end, true);
  window.addEventListener('blur', end);
  return () => {
    end();
    root.removeEventListener('pointerdown', begin, true);
    document.removeEventListener('pointerup', end, true);
    document.removeEventListener('pointercancel', end, true);
    window.removeEventListener('blur', end);
  };
}
