/**
 * Plugin Manifest Schema Tests
 *
 * The contract's manifest schema (`@quilltap/plugin-sdk`), field by field: the
 * name, version, capability, API route and configuration rules a plugin's
 * `manifest.json` must meet.
 */

import { describe, it, expect } from '@jest/globals';
import {
  CONTRACT_VERSION,
  SDK_VERSION,
  validateManifest,
  safeValidateManifest,
  type PluginManifestInput,
} from '@quilltap/plugin-sdk';

/** The fields every manifest below shares. */
const base = {
  contract: CONTRACT_VERSION,
  sdkVersion: SDK_VERSION,
  name: 'qtap-plugin-test',
  title: 'Test Plugin',
  description: 'A test plugin',
  version: '1.0.0',
  author: 'Test Author',
  license: 'MIT',
  main: 'index.js',
  capabilities: [],
};

describe('Plugin Manifest Schema', () => {
  describe('validateManifest', () => {
    it('should validate a minimal valid manifest', () => {
      const result = validateManifest(base);
      expect(result).toBeDefined();
      expect(result.name).toBe('qtap-plugin-test');
    });

    it('should validate a complete manifest', () => {
      const manifest: PluginManifestInput = {
        ...base,
        name: 'qtap-plugin-complete',
        title: 'Complete Plugin',
        description: 'A complete plugin with all fields',
        version: '2.1.3-beta.1',
        author: {
          name: 'Test Author',
          email: 'test@example.com',
          url: 'https://example.com',
        },
        homepage: 'https://example.com/plugin',
        repository: {
          type: 'git',
          url: 'https://github.com/example/plugin.git',
        },
        capabilities: ['TOOL_PROVIDER', 'API_ROUTES'],
        apiRoutes: [
          {
            path: '/api/test',
            methods: ['GET', 'POST'],
            handler: './routes/test.js',
            requiresAuth: true,
            description: 'Test route',
          },
        ],
        configSchema: [
          {
            key: 'apiKey',
            label: 'API Key',
            type: 'password',
            required: true,
          },
        ],
        defaultConfig: {
          apiKey: '',
        },
        permissions: {
          fileSystem: ['user-data'],
          network: ['api.example.com'],
          environment: ['API_KEY'],
          database: true,
          userData: true,
        },
        keywords: ['test', 'example'],
        category: 'UTILITY',
        enabledByDefault: false,
        status: 'BETA',
      };

      const result = validateManifest(manifest);
      expect(result).toBeDefined();
      expect(result.capabilities).toContain('TOOL_PROVIDER');
      expect(result.capabilities).toContain('API_ROUTES');
    });

    it('should reject invalid plugin name format', () => {
      // Must start with 'qtap-plugin-'
      expect(() => validateManifest({ ...base, name: 'invalid-plugin-name' })).toThrow();
    });

    it('should reject invalid version format', () => {
      expect(() => validateManifest({ ...base, version: 'invalid-version' })).toThrow();
    });

    it('should reject invalid capability', () => {
      expect(() => validateManifest({ ...base, capabilities: ['INVALID_CAPABILITY'] })).toThrow();
    });

    it('should reject invalid API route path', () => {
      const manifest = {
        ...base,
        capabilities: ['API_ROUTES'],
        apiRoutes: [
          {
            path: '/invalid-path', // Must start with /api/
            methods: ['GET'],
            handler: './handler.js',
            requiresAuth: true,
          },
        ],
      };

      expect(() => validateManifest(manifest)).toThrow();
    });
  });

  describe('safeValidateManifest', () => {
    it('should return success for valid manifest', () => {
      const result = safeValidateManifest(base);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.name).toBe('qtap-plugin-test');
      }
    });

    it('should return error for invalid manifest', () => {
      const manifest = {
        name: 'invalid-name',
        // Missing required fields
      };

      const result = safeValidateManifest(manifest);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors).toBeDefined();
      }
    });
  });

  describe('Configuration schema validation', () => {
    it('should validate various config field types', () => {
      const manifest = {
        ...base,
        configSchema: [
          {
            key: 'textField',
            label: 'Text Field',
            type: 'text',
            default: 'default',
          },
          {
            key: 'numberField',
            label: 'Number Field',
            type: 'number',
            min: 0,
            max: 100,
          },
          {
            key: 'booleanField',
            label: 'Boolean Field',
            type: 'boolean',
            default: false,
          },
          {
            key: 'selectField',
            label: 'Select Field',
            type: 'select',
            options: [
              { label: 'Option 1', value: 'opt1' },
              { label: 'Option 2', value: 'opt2' },
            ],
          },
        ],
      };

      const result = validateManifest(manifest);
      expect(result).toBeDefined();
      expect(result.configSchema).toHaveLength(4);
    });
  });
});
