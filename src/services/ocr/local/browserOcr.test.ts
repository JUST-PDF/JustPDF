/**
 * 모델 파일 대신 index.html이 왔는지 판별 — Tauri는 .onnx를 text/html로 보내므로 헤더가 아니라 내용으로 본다
 */
import { describe, expect, it } from 'vitest';
import { looksLikeHtml } from './browserOcr';

const encode = (text: string) => new TextEncoder().encode(text);

describe('looksLikeHtml', () => {
  it('index.html 대체 응답은 HTML', () => {
    expect(looksLikeHtml(encode('<!doctype html>\n<html lang="ko">'))).toBe(true);
    expect(looksLikeHtml(encode('﻿  <!DOCTYPE html><html>'))).toBe(true);
    expect(looksLikeHtml(encode('<html><body>'))).toBe(true);
  });

  it('ONNX(protobuf)·사전 텍스트는 HTML이 아니다', () => {
    // ONNX 파일 첫 바이트: 필드 1(ir_version) varint
    expect(looksLikeHtml(new Uint8Array([0x08, 0x07, 0x12, 0x0c, 0x62, 0x61, 0x63, 0x6b]))).toBe(false);
    expect(looksLikeHtml(encode('가\n각\n간\n'))).toBe(false);
    expect(looksLikeHtml(new Uint8Array())).toBe(false);
  });
});
