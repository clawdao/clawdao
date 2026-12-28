import {
  Button,
  ColorPicker,
  Divider,
  Radio,
  Select,
  Space,
  Switch,
  Typography,
} from 'antd';
import React from 'react';
import { DEFAULT_THEME_CONFIG } from './themeUtils';

const { Text } = Typography;

export interface StyleConfigState {
  themePreset: string;
  headingLevel: string;
  headingStyles: Record<string, string>;
  isMacCodeBlock: boolean;
  isShowLineNumber: boolean;
  isUseIndent: boolean;
  isUseJustify: boolean;
  codeTheme: string;
  figcaptionStyle: string;
  primaryColor: string;
  fontFamily: string;
  fontSize: string;
}

export const DEFAULT_STYLE_CONFIG: StyleConfigState = {
  ...DEFAULT_THEME_CONFIG,
};

interface StyleConfigPanelProps {
  config: StyleConfigState;
  onChange: (config: StyleConfigState) => void;
  onReset: () => void;
}

const StyleConfigPanel: React.FC<StyleConfigPanelProps> = ({
  config,
  onChange,
  onReset,
}) => {
  const headingLevelOptions = [
    { label: 'H1', value: 'h1' },
    { label: 'H2', value: 'h2' },
    { label: 'H3', value: 'h3' },
    { label: 'H4', value: 'h4' },
    { label: 'H5', value: 'h5' },
    { label: 'H6', value: 'h6' },
  ];

  const headingStyleOptions = [
    { label: '默认样式', value: 'default' },
    { label: '主题色文字', value: 'color-only' },
    { label: '下边框', value: 'border-bottom' },
    { label: '左边框', value: 'border-left' },
    { label: '自定义', value: 'custom' },
  ];

  const themePresetOptions = [
    { label: '默认样式', value: 'default' },
    { label: '典雅复古', value: 'grace' },
    { label: '简洁现代', value: 'simple' },
  ];

  const codeBlockThemeOptions = [
    {
      label: 'Default',
      value:
        'https://cdn-doocs.oss-cn-shenzhen.aliyuncs.com/npm/highlightjs/11.11.1/styles/default.min.css',
    },
    {
      label: 'Github',
      value:
        'https://cdn-doocs.oss-cn-shenzhen.aliyuncs.com/npm/highlightjs/11.11.1/styles/github.min.css',
    },
    {
      label: 'Github Dark',
      value:
        'https://cdn-doocs.oss-cn-shenzhen.aliyuncs.com/npm/highlightjs/11.11.1/styles/github-dark.min.css',
    },
    {
      label: 'Atom One Dark',
      value:
        'https://cdn-doocs.oss-cn-shenzhen.aliyuncs.com/npm/highlightjs/11.11.1/styles/atom-one-dark.min.css',
    },
    {
      label: 'Monokai',
      value:
        'https://cdn-doocs.oss-cn-shenzhen.aliyuncs.com/npm/highlightjs/11.11.1/styles/monokai.min.css',
    },
    {
      label: 'VS',
      value:
        'https://cdn-doocs.oss-cn-shenzhen.aliyuncs.com/npm/highlightjs/11.11.1/styles/vs.min.css',
    },
    {
      label: 'Dracula',
      value:
        'https://cdn-doocs.oss-cn-shenzhen.aliyuncs.com/npm/highlightjs/11.11.1/styles/dracula.min.css',
    },
  ];

  const figcaptionStyleOptions = [
    { label: '居中淡化', value: 'center-muted' },
    { label: '左对齐', value: 'left' },
    { label: '极简细字', value: 'minimal' },
    { label: '隐藏图注', value: 'hidden' },
  ];

  const updateConfig = (patch: Partial<StyleConfigState>) => {
    onChange({ ...config, ...patch });
  };

  return (
    <div style={{ padding: '0 4px' }}>
      <Space direction="vertical" style={{ width: '100%' }} size="middle">
        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            主题预设
          </Text>
          <div style={{ marginTop: 8 }}>
            <Select
              size="small"
              value={config.themePreset}
              options={themePresetOptions}
              onChange={(v) => updateConfig({ themePreset: v })}
              style={{ width: '100%' }}
            />
          </div>
        </div>

        <Divider style={{ margin: '8px 0' }} />

        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            主题色
          </Text>
          <div style={{ marginTop: 8 }}>
            <Space wrap size={4}>
              {[
                '#1890ff',
                '#4caf50',
                '#ff9800',
                '#00bcd4',
                '#e91e63',
                '#673ab7',
                '#3f51b5',
                '#f44336',
              ].map((color) => (
                <div
                  key={color}
                  onClick={() => updateConfig({ primaryColor: color })}
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 4,
                    backgroundColor: color,
                    cursor: 'pointer',
                    border:
                      config.primaryColor === color
                        ? '2px solid #333'
                        : '1px solid #ddd',
                  }}
                />
              ))}
              <ColorPicker
                size="small"
                value={config.primaryColor}
                onChange={(color) =>
                  updateConfig({ primaryColor: color.toHexString() })
                }
              />
            </Space>
          </div>
        </div>

        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            全文字体
          </Text>
          <div style={{ marginTop: 8 }}>
            <Radio.Group
              size="small"
              value={config.fontFamily}
              onChange={(e) => updateConfig({ fontFamily: e.target.value })}
              style={{ width: '100%' }}
            >
              <Radio.Button
                value="sans-serif"
                style={{ width: '33.33%', textAlign: 'center' }}
              >
                无衬线
              </Radio.Button>
              <Radio.Button
                value="serif"
                style={{ width: '33.33%', textAlign: 'center' }}
              >
                衬线
              </Radio.Button>
              <Radio.Button
                value="monospace"
                style={{ width: '33.34%', textAlign: 'center' }}
              >
                等宽
              </Radio.Button>
            </Radio.Group>
          </div>
        </div>

        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            字号大小
          </Text>
          <div style={{ marginTop: 8 }}>
            <Radio.Group
              size="small"
              value={config.fontSize}
              onChange={(e) => updateConfig({ fontSize: e.target.value })}
              style={{ width: '100%' }}
            >
              <Radio.Button
                value="14px"
                style={{ width: '20%', textAlign: 'center' }}
              >
                14
              </Radio.Button>
              <Radio.Button
                value="15px"
                style={{ width: '20%', textAlign: 'center' }}
              >
                15
              </Radio.Button>
              <Radio.Button
                value="16px"
                style={{ width: '20%', textAlign: 'center' }}
              >
                16
              </Radio.Button>
              <Radio.Button
                value="17px"
                style={{ width: '20%', textAlign: 'center' }}
              >
                17
              </Radio.Button>
              <Radio.Button
                value="18px"
                style={{ width: '20%', textAlign: 'center' }}
              >
                18
              </Radio.Button>
            </Radio.Group>
          </div>
        </div>

        <Divider style={{ margin: '8px 0' }} />

        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            标题样式细调
          </Text>
          <div style={{ marginTop: 8 }}>
            <Space size={4} style={{ width: '100%' }}>
              <Select
                size="small"
                value={config.headingLevel}
                onChange={(v) => updateConfig({ headingLevel: v })}
                options={headingLevelOptions}
                style={{ width: 60 }}
              />
              <Select
                size="small"
                value={
                  (config.headingStyles &&
                    config.headingLevel &&
                    config.headingStyles[config.headingLevel]) ||
                  'default'
                }
                onChange={(v) =>
                  updateConfig({
                    headingStyles: {
                      ...config.headingStyles,
                      [config.headingLevel]: v,
                    },
                  })
                }
                options={headingStyleOptions}
                style={{ flex: 1 }}
              />
            </Space>
          </div>
        </div>

        <Divider style={{ margin: '8px 0' }} />

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
          >
            <Text type="secondary" style={{ fontSize: 12 }}>
              Mac 代码块
            </Text>
            <Switch
              size="small"
              checked={config.isMacCodeBlock}
              onChange={(v) => updateConfig({ isMacCodeBlock: v })}
            />
          </div>
          <div
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
          >
            <Text type="secondary" style={{ fontSize: 12 }}>
              代码行号
            </Text>
            <Switch
              size="small"
              checked={config.isShowLineNumber}
              onChange={(v) => updateConfig({ isShowLineNumber: v })}
            />
          </div>
          <div
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
          >
            <Text type="secondary" style={{ fontSize: 12 }}>
              段落缩进
            </Text>
            <Switch
              size="small"
              checked={config.isUseIndent}
              onChange={(v) => updateConfig({ isUseIndent: v })}
            />
          </div>
          <div
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
          >
            <Text type="secondary" style={{ fontSize: 12 }}>
              两端对齐
            </Text>
            <Switch
              size="small"
              checked={config.isUseJustify}
              onChange={(v) => updateConfig({ isUseJustify: v })}
            />
          </div>
        </div>

        <Divider style={{ margin: '8px 0' }} />

        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            代码主题
          </Text>
          <Select
            size="small"
            value={config.codeTheme}
            options={codeBlockThemeOptions}
            onChange={(v) => updateConfig({ codeTheme: v })}
            style={{ width: '100%', marginTop: 8 }}
          />
        </div>

        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            图注格式
          </Text>
          <Select
            size="small"
            value={config.figcaptionStyle}
            options={figcaptionStyleOptions}
            onChange={(v) => updateConfig({ figcaptionStyle: v })}
            style={{ width: '100%', marginTop: 8 }}
          />
        </div>

        <Button block danger size="small" ghost onClick={onReset} style={{ marginTop: 8 }}>
          重置样式
        </Button>
      </Space>
    </div>
  );
};

export default StyleConfigPanel;
