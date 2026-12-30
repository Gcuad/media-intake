import { describe, expect, it } from 'vitest';
import { routeByResolution } from '../lib/gate.mjs';

const thresholds = { minWidth: 500, smallWidth: 800, heroWidth: 1200 };
const route = (width, height = 500) => routeByResolution({ width, height }, thresholds);

describe('routeByResolution', () => {
  it('rejects one pixel below the configured minimum and names both numbers', () => {
    const r = route(499);
    expect(r).toMatchObject({ rejected: true, slot: null });
    expect(r.reason).toContain('499px');
    expect(r.reason).toContain('500px');
  });

  it('accepts exactly at the minimum and flags it as small', () => {
    expect(route(500)).toEqual({ rejected: false, slot: 'gallery', small: true, reason: null });
  });

  it('stops flagging photos as small at the configured width', () => {
    expect(route(799).small).toBe(true);
    expect(route(800).small).toBe(false);
  });

  it('routes to hero at the configured width', () => {
    expect(route(1199).slot).toBe('gallery');
    expect(route(1200).slot).toBe('hero');
  });

  it('throws on a dimension that is not a positive integer', () => {
    expect(() => route(0)).toThrow(TypeError);
    expect(() => route(12.5)).toThrow(TypeError);
    expect(() => route(undefined)).toThrow(TypeError);
    expect(() => route(900, 0)).toThrow(TypeError);
  });
});
