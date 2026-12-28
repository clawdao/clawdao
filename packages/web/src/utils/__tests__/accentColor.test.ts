import { hexToRgbTriplet, applyAccentColor } from '../accentColor';

describe('hexToRgbTriplet', () => {
  it('converts a 6-digit hex color to an R G B triplet', () => {
    expect(hexToRgbTriplet('#D97757')).toBe('217 119 87');
    expect(hexToRgbTriplet('#000000')).toBe('0 0 0');
    expect(hexToRgbTriplet('#FFFFFF')).toBe('255 255 255');
  });

  it('expands 3-digit hex shorthand', () => {
    expect(hexToRgbTriplet('#f00')).toBe('255 0 0');
  });

  it('falls back to the default accent triplet for invalid input', () => {
    // 默认主题色 = Indigo #6366f1 → 99 102 241（与 index.css :root 同值）
    expect(hexToRgbTriplet('not-a-color')).toBe('99 102 241');
    expect(hexToRgbTriplet('')).toBe('99 102 241');
  });
});

describe('applyAccentColor', () => {
  it('publishes hex and triplet CSS variables on document root', () => {
    applyAccentColor('#123456');
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--claude-accent')).toBe('#123456');
    expect(root.style.getPropertyValue('--claude-accent-hover')).toBe('#123456');
    expect(root.style.getPropertyValue('--claude-accent-rgb')).toBe('18 52 86');
    expect(root.style.getPropertyValue('--claude-accent-hover-rgb')).toBe('18 52 86');
  });

  // index.html 的内联启动页读这两个变量，让启动页跟随设置里的主题色。
  // 只测 CSS 变量存在是不够的 —— 值错了启动页会静默串色，所以逐个断言。
  it('also republishes the splash variables so the launch screen follows the accent', () => {
    applyAccentColor('#123456');
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--cs-accent')).toBe('#123456');
    expect(root.style.getPropertyValue('--cs-accent-rgb')).toBe('18 52 86');
  });

  it('uses the default accent when no color is provided', () => {
    applyAccentColor();
    expect(document.documentElement.style.getPropertyValue('--claude-accent-rgb')).toBe('99 102 241');
    expect(document.documentElement.style.getPropertyValue('--cs-accent')).toBe('#6366f1');
  });
});
