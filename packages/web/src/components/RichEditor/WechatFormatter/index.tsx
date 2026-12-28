import { CopyOutlined, DownloadOutlined, EyeOutlined } from '@ant-design/icons';
import { Button, message, Modal, Radio, Select, Space } from 'antd';
import DOMPurify from 'dompurify';
import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import { marked } from 'marked';
import React, { useState } from 'react';

type ContentFormat = 'markdown' | 'html';

interface WechatFormatterProps {
  content: string;
  contentFormat?: ContentFormat;
  onCopy?: () => void;
  selectedTheme?: string;
  copyLabel?: string;
  previewLabel?: string;
  exportLabel?: string;
  showCopyButton?: boolean;
  showPreviewButton?: boolean;
  showExportButton?: boolean;
}

const WechatFormatter: React.FC<WechatFormatterProps> = ({
  content,
  contentFormat = 'markdown',
  onCopy,
  selectedTheme = 'classic',
  copyLabel = '复制到公众号',
  previewLabel = '预览',
  exportLabel = '导出',
  showCopyButton = true,
  showPreviewButton = true,
  showExportButton = true,
}) => {
  const [previewVisible, setPreviewVisible] = useState(false);
  const [exportFormat, setExportFormat] = useState<'html' | 'pdf'>('html');
  const [theme, setTheme] = useState<string>(selectedTheme);

  React.useEffect(() => {
    setTheme(selectedTheme);
  }, [selectedTheme]);

  const convertToHtml = () => {
    if (contentFormat === 'html') {
      return DOMPurify.sanitize(content || '');
    }
    const html = marked.parse(content || '');
    return DOMPurify.sanitize(html as string);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      message.success('已复制到剪贴板');
      onCopy?.();
    } catch {
      message.error('复制失败');
    }
  };

  const handlePreview = () => {
    setPreviewVisible(true);
  };

  const handleExport = async () => {
    if (exportFormat === 'html') {
      const html = convertToHtml();
      const blob = new Blob([html], { type: 'text/html' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'article.html';
      a.click();
      URL.revokeObjectURL(url);
    } else {
      const element = document.getElementById('preview-content');
      if (element) {
        const canvas = await html2canvas(element);
        const pdf = new jsPDF('p', 'mm', 'a4');
        const imgData = canvas.toDataURL('image/png');
        const imgProps = pdf.getImageProperties(imgData);
        const pdfWidth = pdf.internal.pageSize.getWidth();
        const pdfHeight = (imgProps.height * pdfWidth) / imgProps.width;
        pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight);
        pdf.save('article.pdf');
      }
    }
  };

  return (
    <>
      <Space>
        {showCopyButton && (
          <Button icon={<CopyOutlined />} onClick={handleCopy}>
            {copyLabel}
          </Button>
        )}
        {showPreviewButton && (
          <Button icon={<EyeOutlined />} onClick={handlePreview}>
            {previewLabel}
          </Button>
        )}
        {showExportButton && (
          <Button icon={<DownloadOutlined />} onClick={handleExport}>
            {exportLabel}
          </Button>
        )}
      </Space>

      <Modal
        title="预览"
        open={previewVisible}
        onCancel={() => setPreviewVisible(false)}
        width={800}
        footer={[
          <Select
            key="theme"
            value={theme}
            onChange={(value) => setTheme(value)}
            style={{ width: 140 }}
            options={[
              { label: '经典主题', value: 'classic' },
              { label: '温暖主题', value: 'warm' },
              { label: '简洁主题', value: 'clean' },
            ]}
          />,
          <Radio.Group
            key="format"
            value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value)}
          >
            <Radio.Button value="html">HTML</Radio.Button>
            <Radio.Button value="pdf">PDF</Radio.Button>
          </Radio.Group>,
          <Button key="export" type="primary" onClick={handleExport}>
            导出
          </Button>,
        ]}
      >
        <div className={`wechat-theme-wrapper theme-${theme}`}>
          <div
            id="preview-content"
            className="wechat-preview preview-content"
            dangerouslySetInnerHTML={{ __html: convertToHtml() }}
          />
        </div>
      </Modal>
    </>
  );
};

export default WechatFormatter;
