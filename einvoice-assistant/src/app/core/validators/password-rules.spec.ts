import { describe, it, expect } from 'vitest';
import { isStrongPassword, passwordChecks } from './password-rules';

describe('password rules', () => {
  it('counts / and other symbols as special characters', () => {
    for (const s of ['/', '~', '`', '.', '!', '@', '#', '£', '?', '\\']) {
      expect(passwordChecks(`qweASD123${s}`).special).toBe(true);
      expect(isStrongPassword(`qweASD123${s}`)).toBe(true);
    }
  });
  it('the ticks and the verdict agree', () => {
    for (const p of ['qweASD123', 'qweasd12/', 'QWEASD12/', 'qweASDzz/', 'qA1/', 'qwe ASD123']) {
      expect(isStrongPassword(p)).toBe(Object.values(passwordChecks(p)).every(Boolean));
      expect(isStrongPassword(p)).toBe(false);
    }
  });
});
