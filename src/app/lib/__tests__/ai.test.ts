import { describe, expect, it } from 'vitest';
import { normalizeTitleProposals } from '../ai';

describe('normalizeTitleProposals', () => {
  it('accepts {proposals} and bare arrays, trims, keeps case', () => {
    expect(normalizeTitleProposals({ proposals: [[' 10 ', 'ASTUCES', 'GIT']] }, 3, 4)).toEqual([['10', 'ASTUCES', 'GIT']]);
    expect(normalizeTitleProposals([['Ça', 'MARCHE']], 2, 4)).toEqual([['Ça', 'MARCHE']]);
  });

  it('merges the shortest adjacent pair when there are too many lines', () => {
    expect(normalizeTitleProposals([['NEVER', 'DO', 'THIS', 'AGAIN']], 2, 4)).toEqual([['NEVER DO THIS', 'AGAIN']]);
    expect(normalizeTitleProposals([['A', 'B', 'C']], 1, 4)).toEqual([['A B C']]);
  });

  it('splits the longest line when there are too few, then pads', () => {
    expect(normalizeTitleProposals([['STOP USING GIT']], 2, 4)).toEqual([['STOP', 'USING GIT']]);
    expect(normalizeTitleProposals([['WOW']], 3, 4)).toEqual([['WOW', '', '']]);
  });

  it('accepts newline-separated strings and numbers', () => {
    expect(normalizeTitleProposals({ proposals: ['TOP\n10'] }, 2, 4)).toEqual([['TOP', '10']]);
    expect(normalizeTitleProposals({ proposals: [[10, 'TIPS']] }, 2, 4)).toEqual([['10', 'TIPS']]);
  });

  it('drops empty and duplicate proposals and caps the count', () => {
    const raw = { proposals: [[], ['', ' '], ['GO'], ['go'], ['NOW'], ['YES'], 42] };
    expect(normalizeTitleProposals(raw, 1, 2)).toEqual([['GO'], ['NOW']]);
  });

  it('returns nothing for malformed JSON', () => {
    expect(normalizeTitleProposals(null, 2, 3)).toEqual([]);
    expect(normalizeTitleProposals({ ideas: [] }, 2, 3)).toEqual([]);
  });
});
