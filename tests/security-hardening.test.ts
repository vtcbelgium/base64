import { describe, it, expect } from 'vitest';
import { Buffer } from 'node:buffer';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import {
  decodeToBytes,
  decodeToText,
  detectFileType,
  encodeBytes,
  encodeText,
  inspectBase64,
} from '../src/base64.ts';

const CHUNK = 0x8000;

const FORBIDDEN_AD_CLAIMS = [
  'zero ads',
  'never ads',
  'ad-free',
  'ad free',
  'free forever',
  'no ads',
  'ad-heavy',
  'no advertising',
  'without ads',
  'never any ads',
];

const AD_NETWORK_HOSTS = [
  'googlesyndication.com',
  'doubleclick.net',
  'googleadservices.com',
  'adservice.google',
  'amazon-adsystem.com',
  'facebook.net',
  'googletagmanager.com',
  'google-analytics.com',
];

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function checksum(bytes: Uint8Array): number {
  let hash = 0;
  for (let i = 0; i < bytes.length; i++) hash = (hash + bytes[i] * (i + 1)) >>> 0;
  return hash;
}

function assertRoundTrip(bytes: Uint8Array, urlSafe = false): void {
  const encoded = encodeBytes(bytes, { urlSafe });
  const decoded = decodeToBytes(encoded);
  expect(decoded.length).toBe(bytes.length);
  expect(checksum(decoded)).toBe(checksum(bytes));
  expect(decoded[0]).toBe(bytes[0]);
  expect(decoded[bytes.length - 1]).toBe(bytes[bytes.length - 1]);
  if (urlSafe) expect(encoded).not.toMatch(/[+/=]/);
}

const html = readFileSync(resolve(__dirname, '../index.html'), 'utf-8');
const document = new JSDOM(html).window.document;

describe('UTF-8, emoji, and surrogate pairs', () => {
  it('matches the RFC 4648 section 4 vectors', () => {
    const vectors: Array<[string, string]> = [
      ['', ''],
      ['f', 'Zg=='],
      ['fo', 'Zm8='],
      ['foo', 'Zm9v'],
      ['foob', 'Zm9vYg=='],
      ['fooba', 'Zm9vYmE='],
      ['foobar', 'Zm9vYmFy'],
    ];
    for (const [text, encoded] of vectors) {
      expect(encodeText(text)).toBe(encoded);
      expect(decodeToText(encoded)).toBe(text);
    }
  });

  it('round-trips emoji, ZWJ sequences, flags, and non-BMP ideographs', () => {
    const samples = ['🚀', '👍🏽', '👨‍👩‍👧‍👦', '🇧🇪', '𠮷', '\u{1D5D4}', '你好'];
    for (const text of samples) {
      expect(decodeToText(encodeText(text))).toBe(text);
      expect(encodeText(text)).toBe(Buffer.from(text, 'utf8').toString('base64'));
      expect(inspectBase64(encodeText(text)).isText).toBe(true);
    }
  });

  it('keeps NFC and NFD as distinct encodings', () => {
    const nfc = 'é';
    const nfd = 'e\u0301';
    expect(nfc).not.toBe(nfd);
    expect(encodeText(nfc)).not.toBe(encodeText(nfd));
    expect(decodeToText(encodeText(nfc))).toBe(nfc);
    expect(decodeToText(encodeText(nfd))).toBe(nfd);
  });

  it('encodes astral characters as UTF-8, not CESU-8 surrogate halves', () => {
    expect(encodeText('🚀')).toBe('8J+agA==');
    expect(encodeText('\uD83D\uDE80')).toBe('8J+agA==');
    const cesu8 = Buffer.from([0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80]).toString('base64');
    expect(encodeText('🚀')).not.toBe(cesu8);
    expect(() => decodeToText(cesu8)).toThrow(/utf-8/i);
    expect(Array.from(decodeToBytes(cesu8))).toEqual([0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80]);
  });

  it('replaces lone surrogates with U+FFFD instead of emitting invalid UTF-8', () => {
    for (const broken of ['\uD800', '\uDC00', 'a\uD800b', '\uD800\uD800']) {
      const encoded = encodeText(broken);
      expect(encoded).toBe(Buffer.from(broken).toString('base64'));
      expect(decodeToText(encoded)).toBe(Buffer.from(broken).toString('utf8'));
      expect(decodeToText(encoded)).not.toBe(broken);
      expect(decodeToBytes(encoded).some((byte) => byte >= 0x80)).toBe(true);
    }
    expect(decodeToText(encodeText('\uD800'))).toBe('\uFFFD');
  });

  it('preserves NUL, bidi overrides, BOM, and zero-width characters', () => {
    const samples = ['before\0after', 'a\u202Eb', '\uFEFFtext', 'wo\u200Brd', 'line\u2028sep\u2029'];
    for (const text of samples) {
      expect(decodeToText(encodeText(text))).toBe(text);
      expect(Array.from(decodeToBytes(encodeText(text)))).toEqual(Array.from(bytesOf(text)));
    }
    expect(inspectBase64(encodeText('before\0after')).isText).toBe(false);
    expect(inspectBase64(encodeText('a\u202Eb')).isText).toBe(true);
  });

  it('rejects overlong, truncated, and out-of-range UTF-8', () => {
    const invalid = [
      [0xc0, 0xaf],
      [0xe0, 0x80, 0xaf],
      [0xf5, 0x80, 0x80, 0x80],
      [0x80],
      [0xe2, 0x82],
      [0xff, 0xfe],
    ];
    for (const sequence of invalid) {
      const encoded = Buffer.from(sequence).toString('base64');
      expect(() => decodeToText(encoded)).toThrow(/utf-8/i);
      expect(Array.from(decodeToBytes(encoded))).toEqual(sequence);
      expect(inspectBase64(encoded).isText).toBe(false);
    }
  });

  it('treats tab, LF, and CR as text and other C0 controls as binary', () => {
    expect(inspectBase64(encodeText('a\tb\nc\rd')).isText).toBe(true);
    for (const control of ['\u0000', '\u0007', '\u000B', '\u000C', '\u001B']) {
      const info = inspectBase64(encodeText(control));
      expect(info.valid).toBe(true);
      expect(info.isText).toBe(false);
      expect(decodeToText(encodeText(control))).toBe(control);
    }
  });
});

describe('URL-safe Base64', () => {
  it('uses the URL-safe alphabet for plus, slash, and emoji payloads', () => {
    expect(encodeText('<<??>>')).toBe('PDw/Pz4+');
    expect(encodeText('<<??>>', { urlSafe: true })).toBe('PDw_Pz4-');
    expect(encodeBytes(Uint8Array.of(0xff))).toBe('/w==');
    expect(encodeBytes(Uint8Array.of(0xff), { urlSafe: true })).toBe('_w');
    expect(encodeBytes(Uint8Array.of(0xfb))).toBe('+w==');
    expect(encodeBytes(Uint8Array.of(0xfb), { urlSafe: true })).toBe('-w');
    expect(encodeText('🚀', { urlSafe: true })).toBe('8J-agA');
    expect(decodeToText('8J-agA')).toBe('🚀');
    expect(decodeToText('8J-agA==')).toBe('🚀');
  });

  it('round-trips unpadded and padded URL-safe input to the same bytes', () => {
    const raw = Uint8Array.of(0xfb, 0xef, 0xff, 0x00, 0x7f, 0x80, 0x2b, 0x2f);
    const standard = encodeBytes(raw);
    const urlSafe = encodeBytes(raw, { urlSafe: true });
    expect(standard).toMatch(/[+/=]/);
    expect(urlSafe).not.toMatch(/[+/=]/);
    expect(decodeToBytes(urlSafe)).toEqual(raw);
    expect(decodeToBytes(standard)).toEqual(raw);
    expect(decodeToBytes(`${urlSafe}==`)).toEqual(raw);
    expect(encodeBytes(raw, { urlSafe: true })).toBe(Buffer.from(raw).toString('base64url'));
  });

  it('classifies variant and padding from the characters that were actually used', () => {
    const urlSafe = inspectBase64('c3ViamVjdHM_X2Q');
    expect(urlSafe.variant).toBe('url-safe');
    expect(urlSafe.padded).toBe(false);
    const paddedUrl = inspectBase64('c3ViamVjdHM_X2Q=');
    expect(paddedUrl.variant).toBe('url-safe');
    expect(paddedUrl.padded).toBe(true);
    expect(paddedUrl.byteLength).toBe(urlSafe.byteLength);
    const standard = inspectBase64('PDw/Pz4+');
    expect(standard.variant).toBe('standard');
    expect(standard.padded).toBe(false);
    expect(inspectBase64('+w==').variant).toBe('standard');
    expect(inspectBase64('-w').variant).toBe('url-safe');
  });

  it('drops padding on URL-safe encodings of every remainder class', () => {
    expect(encodeText('M', { urlSafe: true })).toBe('TQ');
    expect(encodeText('Ma', { urlSafe: true })).toBe('TWE');
    expect(encodeText('Man', { urlSafe: true })).toBe('TWFu');
    expect(decodeToText('TQ')).toBe('M');
    expect(decodeToText('TWE')).toBe('Ma');
    expect(decodeToText('TWFu')).toBe('Man');
  });
});

describe('invalid padding and malformed input', () => {
  it('restores missing or short padding and rejects three or more padding characters', () => {
    expect(decodeToText('TQ')).toBe('M');
    expect(decodeToText('TQ=')).toBe('M');
    expect(decodeToText('TQ==')).toBe('M');
    expect(decodeToText('TWE=')).toBe('Ma');
    expect(decodeToText('TWE==')).toBe('Ma');
    expect(decodeToBytes('TW')).toEqual(Uint8Array.from(Buffer.from('TW==', 'base64')));
    for (const bad of ['TQ===', '====', 'A===', 'T===', 'SGk===']) {
      expect(() => decodeToBytes(bad)).toThrow(/invalid/i);
      expect(inspectBase64(bad).valid).toBe(false);
    }
  });

  it('rejects a 4n+1 length, embedded padding, and characters outside the alphabet', () => {
    for (const bad of ['A', 'AAAAB', 'SGVsb', 'T=Q=', 'YW=j', 'SGVsbG8*', 'SGVsbG8!', 'SGVs.bG8=', 'YQ\0==']) {
      expect(() => decodeToBytes(bad)).toThrow(/invalid|length/i);
      const info = inspectBase64(bad);
      expect(info.valid).toBe(false);
      expect(info.error).toMatch(/invalid|length/i);
    }
  });

  it('strips unicode whitespace and a data-URL prefix, and rejects non-base64 data URLs', () => {
    expect(decodeToText('data:text/plain;charset=utf-8;base64,SGk=')).toBe('Hi');
    expect(decodeToText('DATA:TEXT/PLAIN;BASE64,SGk=')).toBe('Hi');
    expect(decodeToText('data:text/plain;base64,\nSGk=')).toBe('Hi');
    expect(decodeToText('SGVs\u00a0bG8=')).toBe('Hello');
    expect(decodeToText('SGVs\u2003bG8=')).toBe('Hello');
    expect(decodeToText('\uFEFFSGVs\uFEFFbG8=')).toBe('Hello');
    expect(decodeToText(`${' '.repeat(100_000)}SGk=`)).toBe('Hi');
    expect(() => decodeToText('data:text/plain,SGVsbG8=')).toThrow(/invalid/i);
    expect(() => decodeToText('data:text/html;base64')).toThrow(/invalid/i);
  });

  it('rejects homoglyphs and does not execute decoded markup or javascript URIs', () => {
    for (const bad of ['SGVsbG\u0430', '\uFF21AAA', '\u0391AAA', 'javascript:alert(1)', '<script>']) {
      expect(() => decodeToText(bad)).toThrow(/invalid/i);
    }
    const markup = '<script>alert(1)</script>';
    expect(decodeToText(encodeText(markup))).toBe(markup);
    expect(decodeToText(encodeText('javascript:alert(1)'))).toBe('javascript:alert(1)');
    expect(decodeToText(encodeText('&amp;'))).toBe('&amp;');
  });

  it('treats empty, whitespace-only, and padding-only input as empty bytes', () => {
    for (const input of ['', '   ', '\n\t', '=', '==']) {
      expect(Array.from(decodeToBytes(input))).toEqual([]);
      const info = inspectBase64(input);
      expect(info.valid).toBe(true);
      expect(info.byteLength).toBe(0);
    }
    expect(encodeText('')).toBe('');
    expect(encodeBytes(new Uint8Array(), { urlSafe: true })).toBe('');
  });

  it('keeps malformed input inside inspectBase64 instead of throwing', () => {
    const info = inspectBase64(`****${'A'.repeat(50)}`);
    expect(info.valid).toBe(false);
    expect(info.error).toMatch(/invalid/i);
    expect(info.charLength).toBe(54);
  });
});

describe('oversized payloads', () => {
  it('round-trips payloads on both sides of the 32,768-byte chunk boundary', () => {
    for (const size of [CHUNK - 1, CHUNK, CHUNK + 1, CHUNK * 2, CHUNK * 2 + 1]) {
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i++) bytes[i] = i & 0xff;
      const decoded = decodeToBytes(encodeBytes(bytes));
      const decodedUrl = decodeToBytes(encodeBytes(bytes, { urlSafe: true }));
      expect(decoded).toEqual(bytes);
      expect(decodedUrl).toEqual(bytes);
      expect(decoded[CHUNK - 1]).toBe(bytes[CHUNK - 1]);
      if (size > CHUNK) expect(decoded[CHUNK]).toBe(bytes[CHUNK]);
    }
  });

  it('round-trips a 1 MiB payload in the standard and URL-safe alphabets', () => {
    const size = 1_048_576;
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = (i * 13 + 7) & 0xff;
    bytes[0] = 0x00;
    bytes[CHUNK - 1] = 0xa5;
    bytes[CHUNK] = 0x5a;
    bytes[size - 1] = 0xff;
    assertRoundTrip(bytes, false);
    assertRoundTrip(bytes, true);
    const encoded = encodeBytes(bytes);
    expect(encoded.length).toBe(Math.ceil(size / 3) * 4);
    expect(inspectBase64(encoded).byteLength).toBe(size);
    expect(inspectBase64(encoded).isText).toBe(false);
  });

  it('rejects oversized impossible lengths and padding floods before decoding', () => {
    const impossible = 'A'.repeat(100_001);
    expect(impossible.length % 4).toBe(1);
    expect(() => decodeToBytes(impossible)).toThrow(/length/i);
    expect(inspectBase64(impossible).valid).toBe(false);
    expect(() => decodeToBytes(`${'A'.repeat(100_000)}*`)).toThrow(/invalid/i);
    expect(() => decodeToBytes('='.repeat(100_000))).toThrow(/invalid/i);
    expect(() => decodeToText('\0'.repeat(10_000) + 'SGk=')).toThrow(/invalid/i);
  });
});

describe('binary round-trips', () => {
  it('matches Node for every payload length from 0 through 64 in both alphabets', () => {
    for (let size = 0; size <= 64; size++) {
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i++) bytes[i] = (i * 17 + 3) & 0xff;
      expect(encodeBytes(bytes)).toBe(Buffer.from(bytes).toString('base64'));
      expect(encodeBytes(bytes, { urlSafe: true })).toBe(Buffer.from(bytes).toString('base64url'));
      expect(decodeToBytes(encodeBytes(bytes))).toEqual(bytes);
      expect(decodeToBytes(encodeBytes(bytes, { urlSafe: true }))).toEqual(bytes);
    }
  });

  it('round-trips the full byte set, interior NULs, and a binary data URL', () => {
    const all = new Uint8Array(256).map((_, i) => i);
    expect(decodeToBytes(encodeBytes(all, { urlSafe: true }))).toEqual(all);
    const holed = Uint8Array.of(0x00, 0x41, 0x00, 0xff, 0x00);
    expect(decodeToBytes(encodeBytes(holed))).toEqual(holed);
    const dataUrl = `data:application/octet-stream;base64,${encodeBytes(holed)}`;
    expect(decodeToBytes(dataUrl)).toEqual(holed);
    expect(() => decodeToText(encodeBytes(Uint8Array.of(0xff)))).toThrow(/utf-8/i);
  });

  it('preserves file signatures across a round trip and does not treat them as text', () => {
    const samples: Array<{ bytes: number[]; mime: string }> = [
      { bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], mime: 'image/png' },
      { bytes: [0xff, 0xd8, 0xff, 0xe0], mime: 'image/jpeg' },
      { bytes: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], mime: 'image/gif' },
      { bytes: [0x47, 0x49, 0x46, 0x38, 0x37, 0x61], mime: 'image/gif' },
      { bytes: [0x25, 0x50, 0x44, 0x46, 0x2d], mime: 'application/pdf' },
      { bytes: [0x50, 0x4b, 0x03, 0x04], mime: 'application/zip' },
      { bytes: [0x1f, 0x8b, 0x08], mime: 'application/gzip' },
      { bytes: [0x3c, 0x73, 0x76, 0x67], mime: 'image/svg+xml' },
      {
        bytes: [0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50],
        mime: 'image/webp',
      },
    ];
    for (const sample of samples) {
      const bytes = Uint8Array.from(sample.bytes);
      const decoded = decodeToBytes(encodeBytes(bytes));
      expect(decoded).toEqual(bytes);
      const info = inspectBase64(encodeBytes(bytes, { urlSafe: true }));
      expect(info.fileType?.mime).toBe(sample.mime);
      expect(info.isText).toBe(false);
      expect(detectFileType(decoded)?.mime).toBe(sample.mime);
    }
  });

  it('does not classify truncated or lookalike headers as known file types', () => {
    expect(detectFileType(new Uint8Array())).toBeNull();
    expect(detectFileType(Uint8Array.of(0x89, 0x50, 0x4e))).toBeNull();
    expect(detectFileType(Uint8Array.of(0x52, 0x49, 0x46, 0x46))).toBeNull();
    const wave = new Uint8Array(12);
    wave.set([0x52, 0x49, 0x46, 0x46], 0);
    wave.set([0x57, 0x41, 0x56, 0x45], 8);
    expect(detectFileType(wave)).toBeNull();
    expect(detectFileType(bytesOf('<SVG'))).toBeNull();
    expect(detectFileType(bytesOf('<?xml version="1.0"?><svg></svg>'))).toBeNull();
  });
});

describe('static WCAG and SEO metadata', () => {
  it('exposes lang, one bounded title, charset, viewport, and a description', () => {
    expect(document.documentElement.lang).toBe('en');
    expect(document.querySelectorAll('title')).toHaveLength(1);
    const title = document.title.trim();
    expect(title.length).toBeGreaterThanOrEqual(15);
    expect(title.length).toBeLessThanOrEqual(120);
    expect(title).toMatch(/Base64/i);
    const charset = document.querySelector('meta[charset]')?.getAttribute('charset') ?? '';
    expect(charset.toLowerCase()).toBe('utf-8');
    const viewport = document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? '';
    expect(viewport).toContain('width=device-width');
    expect(viewport).toContain('initial-scale=1');
    const descriptions = document.querySelectorAll('meta[name="description"]');
    expect(descriptions).toHaveLength(1);
    const description = descriptions[0].getAttribute('content')?.trim() ?? '';
    expect(description.length).toBeGreaterThanOrEqual(40);
    expect(description.length).toBeLessThanOrEqual(320);
    expect(description).toMatch(/client-side|browser/i);
  });

  it('publishes canonical, robots, and Open Graph / Twitter metadata', () => {
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href');
    expect(canonical).toBe('https://base64.othrys.be/');
    const robots = document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '';
    expect(robots).toContain('index');
    expect(robots).toContain('follow');
    const og = (property: string) =>
      document.querySelector(`meta[property="${property}"]`)?.getAttribute('content')?.trim() ?? '';
    expect(og('og:type')).toBe('website');
    expect(og('og:title').length).toBeGreaterThan(10);
    expect(og('og:description').length).toBeGreaterThan(20);
    expect(og('og:url')).toBe(canonical);
    expect(og('og:image')).toMatch(/^https:\/\/base64\.othrys\.be\/.+/);
    const twitter = (name: string) =>
      document.querySelector(`meta[name="${name}"]`)?.getAttribute('content')?.trim() ?? '';
    expect(twitter('twitter:card')).toBe('summary_large_image');
    expect(twitter('twitter:title').length).toBeGreaterThan(10);
    expect(twitter('twitter:description').length).toBeGreaterThan(20);
    expect(twitter('twitter:image')).toBe(og('og:image'));
  });

  it('contains no Rule 9 forbidden ad claims in title, metadata, or body', () => {
    const metadata = [
      document.title,
      ...[...document.querySelectorAll('meta')].map((meta) => meta.getAttribute('content') ?? ''),
      ...[...document.querySelectorAll('script[type="application/ld+json"]')].map((script) => script.textContent ?? ''),
    ];
    const haystacks = [html, document.body.textContent ?? '', ...metadata];
    for (const phrase of FORBIDDEN_AD_CLAIMS) {
      for (const haystack of haystacks) {
        expect(haystack.toLowerCase()).not.toContain(phrase);
      }
    }
  });

  it('has one h1, a skip link, and landmark regions', () => {
    const headings = [...document.querySelectorAll('h1')];
    expect(headings).toHaveLength(1);
    expect(headings[0].textContent?.trim().length).toBeGreaterThan(0);
    const skip = document.querySelector('a.skip-link');
    expect(skip?.getAttribute('href')).toBe('#main-content');
    expect(skip?.textContent?.trim().length).toBeGreaterThan(0);
    expect(document.body.firstElementChild).toBe(skip);
    expect(document.querySelector('main#main-content')).not.toBeNull();
    expect(document.querySelector('header[role="banner"], header')).not.toBeNull();
    expect(document.querySelector('footer[role="contentinfo"], footer')).not.toBeNull();
    expect(document.getElementById('main-content')?.getAttribute('role')).toBe('main');
  });

  it('gives every control an accessible name and keeps ids unique', () => {
    const nameOf = (element: Element) => {
      const aria = element.getAttribute('aria-label')?.trim() ?? '';
      if (aria) return aria;
      const labelledBy = element.getAttribute('aria-labelledby');
      if (labelledBy) {
        const text = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ')
          .trim();
        if (text) return text;
      }
      return (element.textContent ?? '').replace(/\s+/g, ' ').trim();
    };

    for (const button of document.querySelectorAll('button')) {
      expect(nameOf(button).length).toBeGreaterThan(0);
    }
    for (const link of document.querySelectorAll('a')) {
      expect(nameOf(link).length).toBeGreaterThan(0);
    }
    for (const field of document.querySelectorAll('input, textarea, select')) {
      const named = Boolean(field.getAttribute('aria-label')?.trim() || field.closest('label'));
      expect(named).toBe(true);
    }
    for (const image of document.querySelectorAll('img')) {
      expect(image.hasAttribute('alt')).toBe(true);
    }
    for (const svg of document.querySelectorAll('svg')) {
      const hidden = svg.getAttribute('aria-hidden') === 'true' || svg.closest('[aria-hidden="true"]') !== null;
      const named = Boolean(svg.getAttribute('aria-label') || svg.querySelector('title'));
      expect(hidden || named).toBe(true);
    }
    for (const dialog of document.querySelectorAll('dialog')) {
      const labelId = dialog.getAttribute('aria-labelledby');
      expect(labelId).toBeTruthy();
      expect(document.getElementById(labelId ?? '')?.textContent?.trim().length).toBeGreaterThan(0);
    }

    const ids = [...document.querySelectorAll('[id]')].map((element) => element.id);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it('keeps executable scripts same-origin and free of inline code under the CSP', () => {
    const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/i);
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("form-action 'none'");
    const referrer = document.querySelector('meta[name="referrer"]')?.getAttribute('content');
    expect(referrer).toBe('strict-origin-when-cross-origin');

    for (const script of document.querySelectorAll('script')) {
      const src = script.getAttribute('src');
      const type = (script.getAttribute('type') ?? '').toLowerCase();
      if (!src) {
        expect(type).toBe('application/ld+json');
        continue;
      }
      expect(src.startsWith('/') || src.startsWith('./')).toBe(true);
      expect(src).not.toMatch(/^https?:/i);
      const rel = src.replace(/^\.\//, '').replace(/^\//, '');
      const inPublic = resolve(__dirname, '../public', rel);
      const atRoot = resolve(__dirname, '..', rel);
      expect(existsSync(inPublic) || existsSync(atRoot)).toBe(true);
    }
  });

  it('parses JSON-LD WebApplication and FAQPage data', () => {
    const blocks = [...document.querySelectorAll('script[type="application/ld+json"]')].map((script) =>
      JSON.parse(script.textContent ?? '') as { '@type'?: string; name?: string; mainEntity?: unknown[] },
    );
    const app = blocks.find((block) => block['@type'] === 'WebApplication');
    const faq = blocks.find((block) => block['@type'] === 'FAQPage');
    expect(app?.name).toMatch(/Base64/i);
    expect(app && 'url' in app).toBe(true);
    expect(faq?.mainEntity?.length).toBeGreaterThan(0);
  });

  it('does not reference ad-network hosts in markup or the CSP', () => {
    const lower = html.toLowerCase();
    for (const host of AD_NETWORK_HOSTS) {
      expect(lower).not.toContain(host);
    }
  });
});
