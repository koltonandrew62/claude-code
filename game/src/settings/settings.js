// STUB — owned by agent S1. Settings service: get/set/reset with validation, persistence and change events.
import { SETTINGS_SCHEMA, defaultSettings } from './schema.js';
import { savePersisted } from '../core/persist.js';
export function createSettingsService(ctx) {
  const svc = {
    schema: SETTINGS_SCHEMA,
    get: (key) => ctx.state.settings[key],
    set(key, value) {
      ctx.state.settings[key] = value;
      if (key === 'bindings') ctx.input.setBindings(value);
      if (!ctx.headless) savePersisted(ctx.state);
      ctx.events.emit('settings:changed', { key, value });
    },
    reset() { const d = defaultSettings(); for (const k of Object.keys(d)) svc.set(k, d[k]); },
  };
  if (ctx.state.settings.bindings) ctx.input.setBindings(ctx.state.settings.bindings);
  return svc;
}
