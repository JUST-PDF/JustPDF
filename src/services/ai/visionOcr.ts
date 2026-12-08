/**
 * Vision OCR — AI 공급자의 이미지 입력 모델로 페이지 글자를 Markdown으로 읽는다 (runOcr의 PageRecognizer)
 *
 *  - 입력 비트맵은 runOcr가 만든 "레드액션 이후" 비트맵 그대로 → 가린 글자의 픽셀은 공급자에게 가지 않는다.
 *  - 결과는 위치 없는 Markdown(lines: []) → OCR 패널·AI 문맥에 쓰이고, 마스킹이 바뀌면 effectiveOcr가 버린다.
 *    (투명 텍스트 층·앱 안 검색은 위치가 있는 로컬 OCR 결과만 쓴다)
 *  - 취소: runOcr의 signal이 스트리밍 요청을 즉시 끊는다.
 */
import { useSettingsStore } from '../../store/settings';
import type { AiProviderConfig } from '../../store/contracts';
import { AppErrorException, makeAppError } from '../errors/toAppError';
import { registerVisionAvailability, registerVisionRecognizer } from '../ocr/runOcr';
import type { PageRecognizer } from '../ocr/runOcr';
import { keyVault } from '../security/keyVault';
import { rgbaToJpegDataUrl } from './context';
import { aiAppError, imagePart, streamChat } from './openaiCompatible';
import { activeProvider, providerReady, visionModelOf } from './providers';

/** 페이지 이미지 긴 변 (작은 글자도 읽히면서 요청이 너무 크지 않게) */
const VISION_MAX_SIDE = 2048;
const VISION_MAX_OUTPUT_TOKENS = 4096;

export const VISION_OCR_PROMPT = [
  '이 이미지는 문서 한 페이지입니다. 보이는 모든 글자를 원래 읽기 순서대로 빠짐없이 정확하게 옮겨 적으세요.',
  '- 제목·목록은 Markdown으로, 표는 Markdown 표로, 수식은 LaTeX($…$)로 적습니다.',
  '- 검은 상자 등으로 가려진 부분은 추측하지 말고 ***로 적습니다.',
  '- 설명·요약·코드 블록 표시 없이 옮겨 적은 내용만 출력하세요.',
].join('\n');

function visionProvider(): AiProviderConfig | null {
  const { providers } = useSettingsStore.getState().ai;
  const preferred = useSettingsStore.getState().ocr.vision.providerId;
  return providers.find((p) => p.id === preferred) ?? activeProvider();
}

/** 모델이 감싼 ``` 블록 벗기기 */
export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const match = /^```[a-zA-Z]*\n([\s\S]*?)\n?```$/.exec(trimmed);
  return (match ? match[1]! : trimmed).trim();
}

export function visionRecognizer(): PageRecognizer {
  return {
    engine: 'vision-chat',
    lang: 'auto',
    async prepare(_signal, onStage) {
      const provider = visionProvider();
      if (!provider || !providerReady(provider) || !visionModelOf(provider)) {
        throw new AppErrorException(
          makeAppError('auth', { message: 'Vision OCR에 쓸 AI 공급자(이미지 입력 모델·API 키)가 없습니다.', detail: '설정(제목 표시줄 톱니바퀴) > AI 공급자·API 키에서 공급자를 등록하세요.' }),
        );
      }
      onStage(`${provider.label} 준비됨`);
    },
    async recognize(raster, signal, onStage) {
      const provider = visionProvider();
      const model = provider ? visionModelOf(provider) : null;
      if (!provider || !model) throw new AppErrorException(makeAppError('auth', { message: 'Vision OCR 공급자 설정이 사라졌습니다.' }));
      onStage('이미지 보내는 중');
      const dataUrl = rgbaToJpegDataUrl(raster.image, { maxSide: VISION_MAX_SIDE, quality: 0.9 });
      let received = 0;
      try {
        const result = await streamChat(
          { provider, apiKey: keyVault.get(provider.id), temperature: 0 },
          [{ role: 'user', content: [{ type: 'text', text: VISION_OCR_PROMPT }, imagePart(dataUrl)] }],
          {
            maxTokens: VISION_MAX_OUTPUT_TOKENS,
            signal,
            model,
            onDelta: (delta) => {
              received += delta.length;
              onStage(`글자 받는 중 (${received}자)`);
            },
          },
        );
        return { lines: [], markdown: stripCodeFence(result.text) };
      } catch (error) {
        throw new AppErrorException(aiAppError(error));
      }
    },
  };
}

registerVisionRecognizer(visionRecognizer);
registerVisionAvailability(() => {
  const provider = visionProvider();
  return provider !== null && providerReady(provider) && visionModelOf(provider) !== null;
});
