function assertDimension(name, value) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive integer, received ${value}`);
  }
}

export function routeByResolution({ width, height }, { minWidth, smallWidth, heroWidth }) {
  assertDimension('width', width);
  assertDimension('height', height);

  if (width < minWidth) {
    return {
      slot: null,
      rejected: true,
      small: false,
      reason: `width ${width}px is below the ${minWidth}px minimum`,
    };
  }

  return {
    slot: width >= heroWidth ? 'hero' : 'gallery',
    rejected: false,
    small: width < smallWidth,
    reason: null,
  };
}
