/**
 * SecureCredentials unit tests.
 *
 * The service is written against the real browser APIs: WebCrypto for
 * encryption and IndexedDB for persistence. The previous version of this file
 * stubbed both with plain objects whose request callbacks were never invoked,
 * so every `initialize()` awaited a promise that could never resolve and the
 * suite only finished after 16 x 5 s Jest timeouts (~75 s).
 *
 * This version runs the real WebCrypto implementation (Node's `webcrypto`) and
 * a small in-memory IndexedDB fake that delivers request callbacks
 * asynchronously, matching the contract the service relies on.
 */

// Node's WebCrypto — jsdom's `crypto` has `getRandomValues` but no `subtle`.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { webcrypto } = require('crypto') as { webcrypto: Crypto };

type RequestHandler = (event: { target: any }) => void;

interface FakeRequest {
  result?: any;
  error?: any;
  onsuccess: RequestHandler | null;
  onerror: RequestHandler | null;
}

/**
 * Minimal in-memory IndexedDB fake covering the surface the service uses:
 * `open` (with `onupgradeneeded`), `createObjectStore`/`createIndex`,
 * transactional `get`/`put`/`delete`, plain and type-indexed cursors.
 * Request callbacks always fire on a later tick, like the real API.
 */
const createFakeIndexedDB = () => {
  const stores = new Map<string, Map<string, any>>();
  let pendingWriteError: Error | null = null;

  const makeRequest = (compute: () => any): FakeRequest => {
    const request: FakeRequest = {
      result: undefined,
      error: undefined,
      onsuccess: null,
      onerror: null,
    };

    setTimeout(() => {
      try {
        request.result = compute();
        if (request.onsuccess) request.onsuccess({ target: request });
      } catch (error) {
        request.error = error;
        if (request.onerror) request.onerror({ target: request });
      }
    }, 0);

    return request;
  };

  const getRecords = (storeName: string): Map<string, any> => {
    const store = stores.get(storeName);
    if (!store) throw new Error(`Object store "${storeName}" does not exist`);
    return store;
  };

  const makeCursor = (items: any[]): FakeRequest => {
    const request: FakeRequest = {
      result: undefined,
      error: undefined,
      onsuccess: null,
      onerror: null,
    };
    let index = 0;

    const advance = () => {
      if (index >= items.length) {
        request.result = null;
      } else {
        const value = items[index++];
        request.result = { value, continue: advance };
      }
      if (request.onsuccess) request.onsuccess({ target: request });
    };

    setTimeout(advance, 0);
    return request;
  };

  const makeStore = (storeName: string) => ({
    put: (value: any) =>
      makeRequest(() => {
        if (pendingWriteError) {
          const error = pendingWriteError;
          pendingWriteError = null;
          throw error;
        }
        getRecords(storeName).set(value.id, value);
        return value.id;
      }),
    get: (key: string) => makeRequest(() => getRecords(storeName).get(key)),
    delete: (key: string) =>
      makeRequest(() => {
        getRecords(storeName).delete(key);
        return undefined;
      }),
    openCursor: () => makeCursor(Array.from(getRecords(storeName).values())),
    index: (field: string) => ({
      openCursor: (range?: { only?: unknown }) => {
        const records = Array.from(getRecords(storeName).values());
        const matches =
          range && 'only' in range
            ? records.filter((record) => record[field] === range.only)
            : records;
        return makeCursor(matches);
      },
    }),
  });

  const db: any = {
    objectStoreNames: {
      contains: (name: string) => stores.has(name),
    },
    createObjectStore: (name: string) => {
      stores.set(name, new Map());
      return { createIndex: jest.fn() };
    },
    transaction: (_storeNames: string | string[], _mode?: string) => ({
      objectStore: (name: string) => makeStore(name),
    }),
    close: jest.fn(),
  };

  const open = jest.fn((_name: string, _version?: number) => {
    const request: any = {
      result: undefined,
      error: undefined,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };

    setTimeout(() => {
      // As with a real version upgrade, the result is available to
      // `onupgradeneeded` before `onsuccess` fires.
      request.result = db;
      if (request.onupgradeneeded) request.onupgradeneeded({ target: request });
      if (request.onsuccess) request.onsuccess({ target: request });
    }, 0);

    return request;
  });

  return {
    indexedDB: { open },
    keyRange: { only: (value: unknown) => ({ only: value }) },
    open,
    seed(storeName: string, record: any) {
      if (!stores.has(storeName)) stores.set(storeName, new Map());
      stores.get(storeName)!.set(record.id, record);
    },
    getRecord(storeName: string, id: string) {
      return stores.get(storeName)?.get(id);
    },
    failNextWrite() {
      pendingWriteError = new Error('Storage failed');
    },
  };
};

type FakeIndexedDB = ReturnType<typeof createFakeIndexedDB>;

let secureCredentials: typeof import('../secureCredentials').secureCredentials;
let fake: FakeIndexedDB;
let originalCrypto: Crypto;

const installFakeIndexedDB = (instance: FakeIndexedDB) => {
  Object.defineProperty(global, 'indexedDB', {
    value: instance.indexedDB,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(global, 'IDBKeyRange', {
    value: instance.keyRange,
    writable: true,
    configurable: true,
  });
};

beforeAll(() => {
  originalCrypto = (global as any).crypto;
  Object.defineProperty(global, 'crypto', {
    value: webcrypto,
    writable: true,
    configurable: true,
  });

  // The module kicks off `initialize()` at import time; give it a working
  // IndexedDB before it is required. A static import would hoist above this
  // setup and hit the real (absent) IndexedDB, so the require must stay here.
  installFakeIndexedDB(createFakeIndexedDB());
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  secureCredentials = require('../secureCredentials').secureCredentials;
});

afterAll(() => {
  Object.defineProperty(global, 'crypto', {
    value: originalCrypto,
    writable: true,
    configurable: true,
  });
});

beforeEach(() => {
  fake = createFakeIndexedDB();
  installFakeIndexedDB(fake);
  // The manager caches the derived key; reset so each test exercises init.
  (secureCredentials as any).encryptionKey = null;
});

/** Build a persisted-key record from a freshly generated raw AES-GCM key. */
const makeStoredKeyRecord = async () => {
  const key = await webcrypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
  const raw = await webcrypto.subtle.exportKey('raw', key);
  return {
    id: 'propertyai-encryption-key-v1',
    keyData: Array.from(new Uint8Array(raw)),
    createdAt: new Date().toISOString(),
  };
};

describe('SecureCredentials', () => {
  describe('initialize', () => {
    it('should initialize with existing key', async () => {
      fake.seed('encryption_keys', await makeStoredKeyRecord());
      const importKeySpy = jest.spyOn(webcrypto.subtle, 'importKey');

      await secureCredentials.initialize();

      expect(fake.open).toHaveBeenCalledWith('PropertyAICredentials', 1);
      expect(importKeySpy).toHaveBeenCalled();

      importKeySpy.mockRestore();
    });

    it('should generate new key when none exists', async () => {
      const generateKeySpy = jest.spyOn(webcrypto.subtle, 'generateKey');

      await secureCredentials.initialize();

      expect(generateKeySpy).toHaveBeenCalled();
      expect(fake.getRecord('encryption_keys', 'propertyai-encryption-key-v1')).toBeDefined();

      generateKeySpy.mockRestore();
    });
  });

  describe('encrypt/decrypt', () => {
    beforeEach(async () => {
      await secureCredentials.initialize();
    });

    it('should encrypt and decrypt data correctly', async () => {
      const testData = 'sensitive payment information';
      const encrypted = await secureCredentials.encrypt(testData);
      const decrypted = await secureCredentials.decrypt(encrypted);

      expect(encrypted).toHaveProperty('encrypted');
      expect(encrypted).toHaveProperty('iv');
      expect(encrypted).toHaveProperty('salt');
      expect(encrypted).toHaveProperty('algorithm', 'AES-GCM');
      expect(decrypted).toBe(testData);
    });

    it('should handle encryption errors', async () => {
      const encryptSpy = jest
        .spyOn(webcrypto.subtle, 'encrypt')
        .mockRejectedValueOnce(new Error('Encryption failed'));

      await expect(secureCredentials.encrypt('test')).rejects.toThrow('Encryption failed');

      encryptSpy.mockRestore();
    });

    it('should handle decryption errors', async () => {
      const invalidEncrypted = {
        encrypted: 'invalid',
        iv: 'invalid',
        salt: 'invalid',
        algorithm: 'AES-GCM',
      };

      const decryptSpy = jest
        .spyOn(webcrypto.subtle, 'decrypt')
        .mockRejectedValueOnce(new Error('Decryption failed'));

      await expect(secureCredentials.decrypt(invalidEncrypted)).rejects.toThrow('Decryption failed');

      decryptSpy.mockRestore();
    });
  });

  describe('storeCredential', () => {
    beforeEach(async () => {
      await secureCredentials.initialize();
    });

    it('should store credential successfully', async () => {
      const testData = { apiKey: 'sk_test_123', secret: 'secret_value' };
      const id = await secureCredentials.storeCredential('payment', 'stripe', testData);

      expect(id).toMatch(/^payment_stripe_\d+$/);
      expect(fake.getRecord('credentials', id)).toBeDefined();
      expect(await secureCredentials.getCredential(id)).toEqual(testData);
    });

    it('should handle storage errors', async () => {
      fake.failNextWrite();
      const testData = { apiKey: 'sk_test_123' };

      await expect(
        secureCredentials.storeCredential('payment', 'stripe', testData)
      ).rejects.toThrow();
    });
  });

  describe('getCredential', () => {
    beforeEach(async () => {
      await secureCredentials.initialize();
    });

    it('should retrieve and decrypt credential', async () => {
      const testData = { apiKey: 'sk_test_123', secret: 'secret_value' };
      const id = await secureCredentials.storeCredential('payment', 'stripe', testData);

      const result = await secureCredentials.getCredential(id);

      expect(result).toEqual(testData);
    });

    it('should return null for non-existent credential', async () => {
      const result = await secureCredentials.getCredential('nonexistent');

      expect(result).toBeNull();
    });

    it('should return null for expired credential', async () => {
      const testData = { apiKey: 'sk_test_123' };
      const expiredAt = new Date(Date.now() - 1000).toISOString();
      const id = await secureCredentials.storeCredential('payment', 'stripe', testData, expiredAt);

      const result = await secureCredentials.getCredential(id);

      expect(result).toBeNull();
      // Expired credentials are removed on read.
      expect(fake.getRecord('credentials', id)).toBeUndefined();
    });
  });

  describe('updateCredential', () => {
    beforeEach(async () => {
      await secureCredentials.initialize();
    });

    it('should update existing credential', async () => {
      const originalData = { apiKey: 'sk_test_123' };
      const updatedData = { apiKey: 'sk_test_456', secret: 'new_secret' };
      const id = await secureCredentials.storeCredential('payment', 'stripe', originalData);

      await secureCredentials.updateCredential(id, updatedData);

      expect(fake.getRecord('credentials', id)).toBeDefined();
      expect(await secureCredentials.getCredential(id)).toEqual(updatedData);
    });

    it('should throw error for non-existent credential', async () => {
      await expect(
        secureCredentials.updateCredential('nonexistent', { apiKey: 'test' })
      ).rejects.toThrow('Credential not found');
    });
  });

  describe('deleteCredential', () => {
    beforeEach(async () => {
      await secureCredentials.initialize();
    });

    it('should delete credential successfully', async () => {
      const id = await secureCredentials.storeCredential('payment', 'stripe', {
        apiKey: 'sk_test_123',
      });

      await secureCredentials.deleteCredential(id);

      expect(fake.getRecord('credentials', id)).toBeUndefined();
      expect(await secureCredentials.getCredential(id)).toBeNull();
    });
  });

  describe('listCredentials', () => {
    beforeEach(async () => {
      await secureCredentials.initialize();
    });

    it('should list all credentials', async () => {
      await secureCredentials.storeCredential('payment', 'stripe', { apiKey: 'sk_test_123' });
      await secureCredentials.storeCredential('connector', 'transunion', { apiKey: 'key_123' });

      const result = await secureCredentials.listCredentials();

      expect(result).toHaveLength(2);
    });

    it('should list credentials by type', async () => {
      await secureCredentials.storeCredential('payment', 'stripe', { apiKey: 'sk_test_123' });
      await secureCredentials.storeCredential('connector', 'transunion', { apiKey: 'key_123' });

      const result = await secureCredentials.listCredentials('payment');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('payment');
    });
  });

  describe('validateApiKey', () => {
    it('should validate Stripe API keys', () => {
      expect(secureCredentials.validateApiKey('sk_test_1234567890')).toBe(true);
      expect(secureCredentials.validateApiKey('pk_live_1234567890')).toBe(true);
      expect(secureCredentials.validateApiKey('invalid_key')).toBe(false);
    });

    it('should validate generic API keys', () => {
      expect(secureCredentials.validateApiKey('some_long_api_key_123')).toBe(true);
      expect(secureCredentials.validateApiKey('short')).toBe(false);
    });
  });

  describe('maskSensitiveData', () => {
    it('should mask sensitive data correctly', () => {
      expect(secureCredentials.maskSensitiveData('1234567890123456')).toBe('************3456');
      expect(secureCredentials.maskSensitiveData('short')).toBe('*****');
    });
  });

  describe('generateSecureApiKey', () => {
    it('should generate secure API key of correct length', () => {
      const key = secureCredentials.generateSecureApiKey(32);
      expect(key).toHaveLength(32);
      expect(key).toMatch(/^[A-Za-z0-9]+$/);
    });
  });
});
