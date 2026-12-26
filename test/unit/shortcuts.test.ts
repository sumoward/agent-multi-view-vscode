import * as assert from 'assert';
import { describe, it } from 'node:test';
import { terminalShortcut } from '../../src/core/shortcuts';

const altOnly = { altKey: true, ctrlKey: false, metaKey: false, shiftKey: false };

describe('terminal shortcuts', () => {
  it('maps all eight shortcuts by code even when macOS changes the key', () => {
    const cases = [
      { code: 'Digit1', key: '¡', action: { type: 'focusQuadrant', id: 1 } },
      { code: 'Digit2', key: '™', action: { type: 'focusQuadrant', id: 2 } },
      { code: 'Digit3', key: '£', action: { type: 'focusQuadrant', id: 3 } },
      { code: 'Digit4', key: '¢', action: { type: 'focusQuadrant', id: 4 } },
      { code: 'KeyZ', key: 'Ω', action: { type: 'global', command: 'zoom' } },
      { code: 'KeyN', key: 'Dead', action: { type: 'global', command: 'jump' } },
      { code: 'KeyY', key: '¥', action: { type: 'global', command: 'quickApprove' } },
      { code: 'KeyB', key: '∫', action: { type: 'global', command: 'broadcast' } },
    ];
    for (const { code, key, action } of cases) {
      const event = { ...altOnly, code, key };
      assert.deepStrictEqual(terminalShortcut(event), action, code);
    }
  });

  it('leaves unassigned keys alone', () => {
    for (const code of ['', 'Digit5', 'KeyA', 'Numpad1']) {
      const event = { ...altOnly, code, key: 'n' };
      assert.strictEqual(terminalShortcut(event), undefined, code);
    }
  });

  it('requires Alt with no other modifiers', () => {
    const event = { ...altOnly, code: 'KeyN' };
    assert.strictEqual(terminalShortcut({ ...event, altKey: false }), undefined);
    for (const modifier of ['ctrlKey', 'metaKey', 'shiftKey'] as const) {
      assert.strictEqual(terminalShortcut({ ...event, [modifier]: true }), undefined, modifier);
    }
  });
});
