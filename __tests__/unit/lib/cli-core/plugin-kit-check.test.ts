/**
 * The parts of the plugin check (`lib/cli-core/plugins/check.ts`) that are
 * not a plugin load: the issue-path format and the inline-SDK signature. The
 * check itself runs through the CLI against fixtures in
 * `packages/quilltap/lib/__tests__/plugin-commands.test.js`, since it patches
 * Node's resolver, which Jest's module system hides.
 *
 * @jest-environment node
 */

import fs from 'fs';
import path from 'path';

import { findQuilltapCheckout, formatIssuePath, inlineSdkSignature } from '@/lib/cli-core/plugins/check';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

describe('formatIssuePath', () => {
  it.each([
    [[], ''],
    [['category'], 'category'],
    [['capabilities', 0], 'capabilities[0]'],
    [['toolConfig', 'toolName'], 'toolConfig.toolName'],
    [['apiRoutes', 2, 'methods', 0], 'apiRoutes[2].methods[0]'],
  ])('%j → %s', (issuePath, expected) => {
    expect(formatIssuePath(issuePath)).toBe(expected);
  });
});

describe('the inline-SDK signature', () => {
  const sdkSource = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'plugin-sdk', 'src', 'contract', 'host-services.ts'), 'utf8');
  const lentCopy = fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'dist', '_sdk', 'index.js'), 'utf8');

  it("is read from the lent SDK: the logger factory's host-service key", () => {
    const signature = inlineSdkSignature(lentCopy);
    expect(signature).toMatch(/^__quilltap_/);
    // The same key the SDK's source defines for createLogger.
    expect(inlineSdkSignature(sdkSource)).toBe(signature);
  });

  it('reads either quote style, and nothing from text without the key', () => {
    expect(inlineSdkSignature('const G = { createLogger: "__quilltap_x_y" };')).toBe('__quilltap_x_y');
    expect(inlineSdkSignature("createLogger: 'other'")).toBeNull();
  });
});

describe('findQuilltapCheckout', () => {
  it('finds this checkout from a folder inside it', () => {
    expect(findQuilltapCheckout(path.join(REPO_ROOT, '__tests__', 'fixtures', 'plugins', 'kit', 'good-tool'))).toBe(REPO_ROOT);
  });

  it('finds none from the file-system root', () => {
    expect(findQuilltapCheckout(path.parse(REPO_ROOT).root)).toBeNull();
  });
});
