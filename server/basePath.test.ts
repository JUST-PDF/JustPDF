import { describe, expect, it } from 'vitest';
import { webBasePath } from './basePath.ts';

describe('webBasePath (VITE_BASE_PATH → Vite base)', () => {
  it('값이 없거나 비어 있으면 undefined → 기존 기본값 / 유지', () => {
    expect(webBasePath({})).toBeUndefined();
    expect(webBasePath({ VITE_BASE_PATH: '' })).toBeUndefined();
    expect(webBasePath({ VITE_BASE_PATH: '   ' })).toBeUndefined();
  });

  it('GitHub Pages 하위 경로는 그대로 쓰고, 빠진 앞뒤 / 는 채운다', () => {
    expect(webBasePath({ VITE_BASE_PATH: '/JustPDF/' })).toBe('/JustPDF/');
    expect(webBasePath({ VITE_BASE_PATH: '/JustPDF' })).toBe('/JustPDF/');
    expect(webBasePath({ VITE_BASE_PATH: 'JustPDF/' })).toBe('/JustPDF/');
    expect(webBasePath({ VITE_BASE_PATH: '/' })).toBe('/');
  });

  it('전체 URL·상대 경로는 앞부분을 바꾸지 않는다', () => {
    expect(webBasePath({ VITE_BASE_PATH: 'https://cdn.example.com/app' })).toBe('https://cdn.example.com/app/');
    expect(webBasePath({ VITE_BASE_PATH: './' })).toBe('./');
  });

  it('Git Bash가 바꾼 Windows 경로는 깨진 빌드 대신 오류로 멈춘다', () => {
    expect(() => webBasePath({ VITE_BASE_PATH: 'C:/Program Files/Git/JustPDF/' })).toThrow(/MSYS_NO_PATHCONV=1/);
    expect(() => webBasePath({ VITE_BASE_PATH: 'D:\\JustPDF\\' })).toThrow(/PowerShell/);
  });

  it('Tauri 데스크톱 빌드에서는 값이 있어도 무시한다', () => {
    expect(webBasePath({ VITE_BASE_PATH: '/JustPDF/', TAURI_ENV_PLATFORM: 'windows' })).toBeUndefined();
  });
});
