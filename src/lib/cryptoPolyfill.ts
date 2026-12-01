import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256, sha384, sha512 } from '@noble/hashes/sha2.js';

function toUint8Array(data: BufferSource | Uint8Array | ArrayLike<number>): Uint8Array {
  if (data instanceof Uint8Array) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return Uint8Array.from(data);
}

function resolveHashName(alg: AlgorithmIdentifier): string {
  const name = typeof alg === 'string' ? alg : alg?.name || '';
  return name.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function getHashFn(name: string) {
  switch (name) {
    case 'SHA256':
      return sha256;
    case 'SHA384':
      return sha384;
    case 'SHA512':
      return sha512;
    default:
      throw new Error(`Unsupported hash algorithm in HTTP crypto fallback: ${name}`);
  }
}

interface PolyfillCryptoKey {
  type: 'secret';
  extractable: boolean;
  algorithm: KeyAlgorithm;
  usages: KeyUsage[];
  __raw: Uint8Array;
}

const subtleShim = {
  async importKey(
    format: KeyFormat,
    keyData: BufferSource,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[]
  ): Promise<PolyfillCryptoKey> {
    if (format !== 'raw') {
      throw new Error(`Unsupported key format: ${format}`);
    }
    const algName = typeof algorithm === 'string' ? algorithm : algorithm.name;
    return {
      type: 'secret',
      extractable,
      algorithm: { name: algName },
      usages: keyUsages,
      __raw: toUint8Array(keyData),
    };
  },

  async deriveBits(
    algorithm: Pbkdf2Params,
    baseKey: PolyfillCryptoKey,
    length: number
  ): Promise<ArrayBuffer> {
    const algName = resolveHashName(algorithm.name);
    if (algName !== 'PBKDF2') {
      throw new Error(`Unsupported deriveBits algorithm: ${algorithm.name}`);
    }
    const hashFn = getHashFn(resolveHashName(algorithm.hash));
    const salt = toUint8Array(algorithm.salt);
    const dkLen = Math.ceil(length / 8);
    const derived = await pbkdf2Async(hashFn, baseKey.__raw, salt, {
      c: algorithm.iterations,
      dkLen,
      asyncTick: 10,
    });
    return derived.slice().buffer;
  },

  async digest(algorithm: AlgorithmIdentifier, data: BufferSource): Promise<ArrayBuffer> {
    const hashFn = getHashFn(resolveHashName(algorithm));
    const out = hashFn(toUint8Array(data));
    return out.slice().buffer;
  },
};

export function safeRandomUUID(): `${string}-${string}-${string}-${string}-${string}` {
  const g = globalThis as typeof globalThis & { crypto?: Crypto };
  if (
    typeof g.crypto?.randomUUID === 'function' &&
    g.crypto.randomUUID !== safeRandomUUID
  ) {
    return g.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (g.crypto?.getRandomValues) {
    g.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as `${string}-${string}-${string}-${string}-${string}`;
}

export function ensureCryptoSubtle(): void {
  const g = globalThis as typeof globalThis & { crypto?: Crypto };

  const needsSubtle = !g.crypto?.subtle || typeof g.crypto.subtle.importKey !== 'function';
  const needsUuid = typeof g.crypto?.randomUUID !== 'function';

  if (!needsSubtle && !needsUuid) {
    return;
  }

  if (g.crypto) {
    if (needsSubtle) {
      try {
        Object.defineProperty(g.crypto, 'subtle', {
          value: subtleShim,
          configurable: true,
          enumerable: true,
        });
      } catch {
        // Fallback below
      }
    }

    if (needsUuid) {
      try {
        Object.defineProperty(g.crypto, 'randomUUID', {
          value: safeRandomUUID,
          configurable: true,
          enumerable: true,
        });
      } catch {
        // Fallback below
      }
    }

    if (g.crypto.subtle && typeof g.crypto.randomUUID === 'function') return;

    const orig = g.crypto;
    try {
      const proto = Object.getPrototypeOf(orig);
      if (proto) {
        if (!g.crypto.subtle) {
          Object.defineProperty(proto, 'subtle', {
            value: subtleShim,
            configurable: true,
            enumerable: true,
          });
        }
        if (typeof g.crypto.randomUUID !== 'function') {
          Object.defineProperty(proto, 'randomUUID', {
            value: safeRandomUUID,
            configurable: true,
            enumerable: true,
          });
        }
        if (g.crypto.subtle && typeof g.crypto.randomUUID === 'function') return;
      }
    } catch {
      // Fallback to overriding globalThis.crypto below
    }

    try {
      Object.defineProperty(g, 'crypto', {
        value: {
          getRandomValues: orig.getRandomValues.bind(orig),
          randomUUID:
            typeof orig.randomUUID === 'function' ? orig.randomUUID.bind(orig) : safeRandomUUID,
          subtle: orig.subtle || subtleShim,
        },
        configurable: true,
        enumerable: true,
      });
    } catch {
      // Ignore if environment forbids redefining globalThis.crypto
    }
    return;
  }

  try {
    Object.defineProperty(g, 'crypto', {
      value: {
        getRandomValues: <T extends ArrayBufferView | null>(arr: T): T => {
          if (arr && 'length' in arr) {
            const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
            for (let i = 0; i < view.length; i++) {
              view[i] = Math.floor(Math.random() * 256);
            }
          }
          return arr;
        },
        randomUUID: safeRandomUUID,
        subtle: subtleShim,
      },
      configurable: true,
      enumerable: true,
    });
  } catch {
    // Ignore
  }
}

// Execute immediately on module load
ensureCryptoSubtle();
