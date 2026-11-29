import { applySearch } from './paginate-qb';

describe('Literal list search', () => {
  it.each([
    ['  Invoice  ', '%Invoice%'],
    ['AUD_2026', '%AUD\\_2026%'],
    ['50%', '%50\\%%'],
    ['folder\\file', '%folder\\\\file%'],
    ['folder\\', '%folder\\\\%'],
    ['\\%_', '%\\\\\\%\\_%'],
    ["O'Brien", "%O'Brien%"],
    ['వేతనం', '%వేతనం%'],
  ])('binds %s as literal text', (search, pattern) => {
    const qb = { andWhere: jest.fn().mockReturnThis() };
    expect(applySearch(qb as any, search, ['a.title', 'a.notes'])).toBe(qb);
    expect(qb.andWhere).toHaveBeenCalledWith(
      '(a.title ILIKE :__q OR a.notes ILIKE :__q)',
      { __q: pattern },
    );
  });

  it.each([undefined, '', '   '])(
    'does not filter empty search %s',
    (search) => {
      const qb = { andWhere: jest.fn() };
      expect(applySearch(qb as any, search, ['a.title'])).toBe(qb);
      expect(qb.andWhere).not.toHaveBeenCalled();
    },
  );

  it('does not add a condition without searchable columns', () => {
    const qb = { andWhere: jest.fn() };
    applySearch(qb as any, 'text', []);
    expect(qb.andWhere).not.toHaveBeenCalled();
  });
});
