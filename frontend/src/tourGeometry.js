const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function placeTourTooltip(target, tooltip, viewport, { pad = 12, gap = 20 } = {}) {
  const { width, height } = tooltip;
  const centerX = (target.left + target.right) / 2;
  const centerY = (target.top + target.bottom) / 2;
  const candidates = [
    { side: 'bottom', top: target.bottom + gap, left: centerX - width / 2, fits: target.bottom + gap + height <= viewport.height - pad },
    { side: 'top', top: target.top - height - gap, left: centerX - width / 2, fits: target.top - height - gap >= pad },
    { side: 'right', top: centerY - height / 2, left: target.right + gap, fits: target.right + gap + width <= viewport.width - pad },
    { side: 'left', top: centerY - height / 2, left: target.left - width - gap, fits: target.left - width - gap >= pad },
  ];
  const placement = candidates.find(candidate => candidate.fits && (candidate.side === 'left' || candidate.side === 'right'))
    || candidates.find(candidate => candidate.fits)
    || candidates.reduce((best, candidate) => {
      const space = candidate.side === 'bottom' ? viewport.height - target.bottom
        : candidate.side === 'top' ? target.top
          : candidate.side === 'right' ? viewport.width - target.right : target.left;
      return !best || space > best.space ? { candidate, space } : best;
    }, null).candidate;
  const top = clamp(placement.top, pad, viewport.height - height - pad);
  const left = clamp(placement.left, pad, viewport.width - width - pad);
  return {
    side: placement.side,
    top,
    left,
    pointerX: clamp(centerX - left, 18, width - 18),
    pointerY: clamp(centerY - top, 18, height - 18),
  };
}
