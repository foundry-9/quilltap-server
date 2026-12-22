#!/usr/bin/env node
/**
 * axe-shell: run axe-core over the workspace shell in a real browser (5.0
 * port, row A6). The jsdom spec beside the shell
 * (`web/src/app/workspace/workspace-shell.spec.ts`) is the committed proof;
 * this adds what jsdom cannot do: layout, paint and so colour contrast.
 *
 *   node web/scripts/axe-shell.mjs [base-url]      (default http://localhost:3000)
 *
 * It needs a Quilltap server answering pages with the Angular app
 * (`QUILLTAP_UI=angular`, see docs/developer/DEVELOPMENT.md) on an instance
 * that is set up and unlocked, and Playwright with its Chromium (`axe-run.mjs`
 * says where Playwright is looked for).
 *
 * It opens `<base-url>/workspace`, and runs axe at rest and again with: a
 * group's menu open, the profile menu, a panel, the shortcut dialog, the
 * search results, a split workspace, and, at a phone's width, the drawer and
 * a group's sheet over it.
 */

import { runAxe } from './axe-run.mjs';

const pressEscape = async (page) => page.keyboard.press('Escape');
const rail = (id) => `.qt-left-sidebar [data-nav="${id}"]`;
const WIDE = { width: 1280, height: 900 };
const PHONE = { width: 420, height: 800 };

const PASSES = [
  {
    label: "a group's menu open",
    open: async (page) => page.click(rail('conversations')),
    ready: '.qt-left-sidebar-popout [role="menu"] [role="menuitem"]',
    close: pressEscape,
  },
  {
    label: 'the profile menu open',
    open: async (page) => page.click(rail('profile-menu')),
    ready: '.qt-left-sidebar-popout [role="menu"] [role="menuitem"]',
    close: pressEscape,
  },
  {
    label: 'a panel open',
    open: async (page) => page.click(rail('quick-hide')),
    ready: '.qt-left-sidebar-popout[role="dialog"]',
    close: pressEscape,
  },
  {
    label: 'the shortcut dialog open',
    open: async (page) => page.keyboard.press('Shift+?'),
    ready: '.qt-dialog[role="dialog"]',
    close: pressEscape,
  },
  {
    label: 'search results showing',
    open: async (page) => {
      await page.keyboard.press('Control+k');
      await page.keyboard.type('zzzz');
    },
    ready: 'qt-search-bar [role="listbox"]',
    close: async (page) => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.activeElement?.blur?.());
    },
  },
  {
    label: 'a second tab open, and the workspace split',
    open: async (page) => {
      await page.click(rail('characters'));
      await page.keyboard.press('Control+Alt+Backslash');
    },
    ready: '.qt-workspace-pane-chrome[data-pane="right"] [role="tab"]',
    close: async (page) => page.keyboard.press('Control+Alt+Backslash'),
  },
  {
    label: 'narrow: the drawer closed',
    open: async (page) => page.setViewportSize(PHONE),
    ready: '#main-navigation-drawer[data-drawer="closed"][inert]',
    close: async () => {},
  },
  {
    label: 'narrow: the drawer open',
    open: async (page) => page.click('.qt-narrow-menu-button'),
    ready: '#main-navigation-drawer[data-drawer="open"]',
    close: async () => {},
  },
  {
    label: "narrow: a group's sheet over the drawer",
    open: async (page) => page.click(rail('library')),
    ready: '.qt-left-sidebar-popout [role="menu"] [role="menuitem"]',
    close: async (page) => {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.setViewportSize(WIDE);
    },
  },
];

await runAxe({ name: 'axe-shell', path: '/workspace', ready: 'qt-workspace-host qt-tab-view', viewport: WIDE, passes: PASSES });
