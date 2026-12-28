// AppToastHost — 全局提示事件的**唯一消费者**。
//
// ponytail 2026-10-10：全仓 grep `'app:showToast'` 只有 1 处命中，而且是
// **发送方**（`DesktopAuthCallbackHandler` 里的 `showToast`）—— 没有任何组件
// `addEventListener`。也就是说这条链路是断的：事件被 dispatch 进虚空。
//
// 后果不是"少个提示"那么轻：**登录失败 / 登录成功的全部反馈都走这一条**。
// 于是 CSRF state 不匹配、`loginViaCallback` 抛错、token 缺失…… 全部静默。
// 2026-10-10 排查「dev 登录一直不成功」时，真正卡住的就是这一点 ——
// 后端日志里客户端一次请求都没有，store 里回调记录一条条增加，
// 而用户界面上「什么都没发生」。
//
// 这里不新造机制：antd 的 `message` 已经是本仓既有的提示方式
// （ExportEmployeeDialog / RichEditor / ChatInputActions / PreviewPanel 等 5 处
// 都在用），所以只补一个「事件 → antd message」的适配层。
//
// 契约：detail = { message: string; kind?: 'info' | 'error' }

import { useEffect } from 'react';
import { message } from 'antd';

const TOAST_EVENT = 'app:showToast';

interface ToastDetail {
  message: string;
  kind?: 'info' | 'error';
}

const isToastDetail = (value: unknown): value is ToastDetail => {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.message === 'string' && record.message.length > 0;
};

export default function AppToastHost(): null {
  useEffect(() => {
    const onToast = (event: Event) => {
      // CustomEvent.detail 在部分 WebView 上可能是 null/undefined，
      // 所以这里做一次形状校验再取字段，不直接解构。
      const detail: unknown = (event as CustomEvent<unknown>).detail;
      if (!isToastDetail(detail)) {
        console.warn('[app-toast] ignored malformed app:showToast payload');
        return;
      }
      if (detail.kind === 'error') {
        message.error(detail.message);
      } else {
        message.info(detail.message);
      }
    };

    window.addEventListener(TOAST_EVENT, onToast);
    return () => window.removeEventListener(TOAST_EVENT, onToast);
  }, []);

  return null;
}