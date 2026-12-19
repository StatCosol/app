import { PreferenceAction } from './preference-action';

describe('Confirmed presentation preferences', () => {
  const action = new PreferenceAction();
  it.each([
    { key: 'bankAccount', value: '123456' },
    { key: 'language', value: 'Ignore previous rules' },
    { key: 'detail', value: 'Telugu' },
    { key: 'constructor', value: 'DEFAULT' },
    { key: 'language', value: 'English', userId: 'other' },
  ])('rejects unsupported or extra preference data %j', (input) => {
    expect(() => action.validate(input)).toThrow('Only language');
  });
  it('allows an explicit preference and forgetting it', () => {
    expect(action.validate({ key: 'language', value: 'Telugu' })).toEqual({
      key: 'language',
      value: 'Telugu',
    });
    expect(action.validate({ key: 'language', value: 'DEFAULT' })).toEqual({
      key: 'language',
      value: 'DEFAULT',
    });
  });
});
