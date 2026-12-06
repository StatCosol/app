import { describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import { AiConfigComponent } from './ai-config.component';

function setup() {
  const api = {
    getConfig: vi.fn(() => of({ configured: true, modelName: 'gpt-4o-mini' })),
    getStatus: vi.fn(() => of({ aiEnabled: true, message: 'Stored' })),
    updateConfig: vi.fn((_payload: any) => of({ configured: true })),
  };
  const toast = { error: vi.fn(), success: vi.fn() };
  const component = new AiConfigComponent(api as any, { markForCheck: vi.fn() } as any, toast as any);
  return { component, api, toast };
}

describe('AI key replacement safety', () => {
  it('does not send an autofilled key during a settings-only save', () => {
    const { component, api } = setup();
    component.form.apiKey = 'autofilled-login-password';
    component.save();
    expect(api.updateConfig.mock.calls[0][0]).not.toHaveProperty('apiKey');
  });
  it('rejects a masked key without saving any settings', () => {
    const { component, api, toast } = setup();
    component.replaceApiKey = true;
    component.form.apiKey = 'sk-...masked';
    component.save();
    expect(api.updateConfig).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
  });
  it('sends the complete replacement only after explicit selection and clears it on success', () => {
    const { component, api } = setup();
    const key = ['sk', 'project', 'x'.repeat(40)].join('-');
    component.replaceApiKey = true;
    component.form.apiKey = '  ' + key + '  ';
    component.save();
    expect(api.updateConfig.mock.calls[0][0]).toHaveProperty('apiKey', key);
    expect(component.form.apiKey).toBe('');
    expect(component.replaceApiKey).toBe(false);
  });
  it('shows provider rejection without reporting successful save', () => {
    const { component, api, toast } = setup();
    api.updateConfig.mockReturnValue(throwError(() => ({ error: { message: 'Existing key was not changed' } })));
    component.save();
    expect(toast.error).toHaveBeenCalledWith('Existing key was not changed');
    expect(toast.success).not.toHaveBeenCalled();
    expect(component.saving).toBe(false);
  });
});

