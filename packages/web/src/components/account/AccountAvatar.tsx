import { useState } from 'react';

interface AccountAvatarProps {
  url?: string | null;
  avatarUrl?: string | null;
  name?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

// 圆角随尺寸走：sm/md/lg 在模态框里是圆形头像；xl 是侧边栏
// 40px 方形容器（rounded-lg 与按钮一致）。
const SIZE_MAP: Record<string, string> = {
  sm: 'w-6 h-6 text-xs rounded-full',
  md: 'w-8 h-8 text-sm rounded-full',
  lg: 'w-12 h-12 text-base rounded-full',
  xl: 'w-10 h-10 text-base rounded-lg',
};

export default function AccountAvatar({
  url,
  avatarUrl,
  name = '?',
  size = 'md',
  className = '',
}: AccountAvatarProps) {
  const sizeClass = SIZE_MAP[size] || SIZE_MAP.md;
  const imageUrl = url || avatarUrl;

  // ponytail: macOS WKWebView 对 CSP/缓存/网络失败的 img 元素不显示 fallback
  // 文本，只留空白方框（Win WebView2 行为更宽容）。onError 切到首字母 fallback
  // 保证跨平台一致：URL 失败也能看到一个有意义的头像占位。
  const [imgFailed, setImgFailed] = useState(false);

  if (imageUrl && !imgFailed) {
    return (
      <img
        src={imageUrl}
        alt={name}
        onError={() => setImgFailed(true)}
        className={`object-cover ${sizeClass} ${className}`}
      />
    );
  }

  return (
    <div
      className={`bg-gray-200 flex items-center justify-center text-gray-600 ${sizeClass} ${className}`}
    >
      {name.charAt(0).toUpperCase()}
    </div>
  );
}
