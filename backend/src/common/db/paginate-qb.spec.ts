import { DataSource } from 'typeorm';
import { applySearch, applySort, SortConfig } from './paginate-qb';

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

describe('Whitelisted list sorting', () => {
  // Building SQL needs no database connection or application tables.
  const ds = new DataSource({ type: 'postgres' });
  const config: SortConfig = {
    sortMap: { updatedAt: 'r.updated_at', name: 'r.name' },
    defaultSort: 'r.updated_at',
    defaultOrder: 'DESC',
  };
  function query() {
    return ds.createQueryBuilder().select('r.id').from('fixture', 'r');
  }

  it.each([
    'toString',
    'constructor',
    '__proto__',
    'hasOwnProperty',
    'valueOf',
    'toLocaleString',
    'unknown',
    'name DESC; SELECT 1',
    '',
    undefined,
  ])('uses the default for an unlisted key %s', (sort) => {
    const qb = query();
    expect(applySort(qb, sort, undefined, config)).toBe(qb);
    expect(qb.getSql()).toBe(
      'SELECT r.id FROM "fixture" "r" ORDER BY r.updated_at DESC',
    );
  });

  it.each([
    ['ASC', 'ASC'],
    ['desc', 'DESC'],
  ])('preserves requested direction %s on fallback', (input, expected) => {
    const qb = query();
    applySort(qb, 'toString', input, config);
    expect(qb.getSql()).toEqual(
      expect.stringContaining(`ORDER BY r.updated_at ${expected}`),
    );
  });

  it('preserves an explicitly allowed sort key and scope condition', () => {
    const qb = query().where('r.client_id = :client', {
      client: 'isolated-client',
    });
    applySort(qb, 'name', 'asc', config);
    expect(qb.getQueryAndParameters()).toEqual([
      'SELECT r.id FROM "fixture" "r" WHERE r.client_id = $1 ORDER BY r.name ASC',
      ['isolated-client'],
    ]);
  });

  it('ignores inherited keys on a custom map but allows explicitly configured names', () => {
    const sortMap = Object.assign(Object.create({ inherited: 'r.unsafe' }), {
      constructor: 'r.name',
    });
    const inherited = query();
    applySort(inherited, 'inherited', undefined, { ...config, sortMap });
    expect(inherited.getSql()).toEqual(
      expect.stringContaining('ORDER BY r.updated_at DESC'),
    );
    const explicit = query();
    applySort(explicit, 'constructor', undefined, { ...config, sortMap });
    expect(explicit.getSql()).toEqual(
      expect.stringContaining('ORDER BY r.name DESC'),
    );
  });

  it('supports a prototype-free map and the legacy allow-list', () => {
    const sortMap = Object.assign(Object.create(null), { name: 'r.name' });
    const qb = query();
    applySort(qb, 'name', undefined, { ...config, sortMap });
    expect(qb.getSql()).toEqual(
      expect.stringContaining('ORDER BY r.name DESC'),
    );
    applySort(qb, 'toString', undefined, ['r.name'], 'r.updated_at');
    expect(qb.getSql()).toEqual(
      expect.stringContaining('ORDER BY r.updated_at ASC'),
    );
    applySort(qb, 'r.name', 'desc', ['r.name'], 'r.updated_at');
    expect(qb.getSql()).toEqual(
      expect.stringContaining('ORDER BY r.name DESC'),
    );
  });
});
