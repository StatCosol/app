import {
  ENTRY_CATEGORIES,
  entryPoint,
} from './statutory-audit-entry.catalogue';

describe('entryPoint', () => {
  it('names the category, number and form of every checklist point', () => {
    for (const category of ENTRY_CATEGORIES)
      for (const item of category.items)
        expect(entryPoint(item.id)).toMatchObject({
          category: category.name,
          serial: item.serial,
          requirement: item.description,
        });
  });
  it('is empty for a document correction or an unknown point', () => {
    expect(entryPoint(null)).toBeNull();
    expect(entryPoint('nope')).toBeNull();
  });
});
