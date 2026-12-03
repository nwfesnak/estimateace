import { ImageResponse } from 'next/og';

export const PWA_THEME_COLOR = '#10b981';
export const PWA_BACKGROUND_COLOR = '#ffffff';

/**
 * Typography is sized in pixels from the canvas, not nested CSS
 * percentages. Satori (next/og) does not give text nodes a reliable
 * height when font-size and margin are percentages, so "EA" was
 * drawing on top of "Estimate" — and "Estimate" overflowed the 180px
 * Apple icon.
 *
 * Ratios keep both lines inside the maskable safe zone (the central
 * ~80%) at every size the routes serve (180, 512).
 */
const EA_FONT_RATIO = 0.26;
const WORD_FONT_RATIO = 0.11;
const WORD_GAP_RATIO = 0.05;

export function EstimateAceIconMarkup({ size }: { size: number }) {
  const eaFontSize = Math.round(size * EA_FONT_RATIO);
  const wordFontSize = Math.round(size * WORD_FONT_RATIO);
  const wordMarginTop = Math.round(size * WORD_GAP_RATIO);

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: `linear-gradient(135deg, ${PWA_THEME_COLOR} 0%, #059669 100%)`,
        borderRadius: '22%',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#ffffff',
        }}
      >
        <div
          style={{
            display: 'flex',
            fontSize: eaFontSize,
            fontWeight: 800,
            letterSpacing: '-0.04em',
            lineHeight: 1,
          }}
        >
          EA
        </div>
        <div
          style={{
            display: 'flex',
            fontSize: wordFontSize,
            fontWeight: 700,
            marginTop: wordMarginTop,
            letterSpacing: '-0.04em',
            lineHeight: 1,
            opacity: 0.95,
          }}
        >
          Estimate
        </div>
      </div>
    </div>
  );
}

export function renderEstimateAceIcon(size: number) {
  return new ImageResponse(<EstimateAceIconMarkup size={size} />, {
    width: size,
    height: size,
  });
}
