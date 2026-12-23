import 'reflect-metadata';
import { ilike, likeLiteral, pageArgs, paged } from './pagination.js';

describe('likeLiteral', () => {
  it('escapes the LIKE wildcards and the escape character itself', () => {
    expect(likeLiteral('100%')).toBe('100\\%');
    expect(likeLiteral('OIL_FILTER')).toBe('OIL\\_FILTER');
    expect(likeLiteral('C:\\path')).toBe('C:\\\\path');
    expect(likeLiteral('%_\\')).toBe('\\%\\_\\\\');
  });

  it('leaves ordinary text untouched', () => {
    expect(likeLiteral('TS09 EA 1234')).toBe('TS09 EA 1234');
    expect(likeLiteral('')).toBe('');
  });
});

describe('ilike', () => {
  it('builds a case-insensitive contains filter that matches the text literally', () => {
    expect(ilike('ravi')).toEqual({ contains: 'ravi', mode: 'insensitive' });
    // A bare "%" or "_" must not turn into a match-everything wildcard.
    expect(ilike('%')).toEqual({ contains: '\\%', mode: 'insensitive' });
    expect(ilike('_')).toEqual({ contains: '\\_', mode: 'insensitive' });
  });
});

describe('pageArgs / paged', () => {
  it('turns page and limit into skip/take', () => {
    expect(pageArgs({ page: 1, limit: 10 })).toEqual({ skip: 0, take: 10 });
    expect(pageArgs({ page: 3, limit: 15 })).toEqual({ skip: 30, take: 15 });
  });

  it('wraps rows with page metadata and never reports zero pages', () => {
    expect(paged(['a', 'b'], 12, { page: 2, limit: 5 })).toEqual({
      data: ['a', 'b'],
      meta: { total: 12, page: 2, limit: 5, totalPages: 3 },
    });
    expect(paged([], 0, { page: 1, limit: 10 }).meta.totalPages).toBe(1);
  });
});
