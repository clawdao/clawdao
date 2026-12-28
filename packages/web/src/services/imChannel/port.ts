/**
 * ClawDao IM Channel Port
 *
 * 该文件统一封装所有即时通讯渠道（钉钉/飞书/企业微信/POPO/网易/NIM/微信 iLink），
 * 接入到 ClawDao 的 Tauri `invoke()` IPC。
 *
 * 命名规则：所有 Tauri 命令以渠道标识符为前缀（如 `dingtalk_*`、`feishu_*`），
 * 业务侧通过该文件统一调用，避免渠道命令散落在 UI 组件中。
 */

import { invoke } from '@/services/tauri';
import { open } from '@tauri-apps/plugin-shell';

// ============================================================
// 钉钉（DingTalk）扫码登录
// ============================================================

export interface DingTalkQrStartResult {
  url: string;
  device_code: string;
  interval: number;
  expire_in: number;
}

export interface DingTalkQrPollResult {
  done: boolean;
  client_id?: string;
  client_secret?: string;
  status?: string;
  error?: string;
}

export async function dingtalkQrLoginStart(): Promise<DingTalkQrStartResult> {
  return invoke('dingtalk_qr_login_start');
}

export async function dingtalkQrLoginPoll(deviceCode: string): Promise<DingTalkQrPollResult> {
  return invoke('dingtalk_qr_login_poll', { deviceCode });
}

// ============================================================
// 飞书（Feishu）扫码登录
// ============================================================

export interface FeishuQrStartResult {
  url: string;
  device_code: string;
  interval: number;
  expire_in: number;
}

export interface FeishuQrPollResult {
  done: boolean;
  app_id?: string;
  app_secret?: string;
  domain?: string;
  status?: string;
  error?: string;
}

export async function feishuQrLoginStart(isLark: boolean = false): Promise<FeishuQrStartResult> {
  return invoke('feishu_qr_login_start', { isLark });
}

export async function feishuQrLoginPoll(deviceCode: string, isLark: boolean = false): Promise<FeishuQrPollResult> {
  return invoke('feishu_qr_login_poll', { deviceCode, isLark });
}

// ============================================================
// 企业微信（WeCom）扫码登录
// ============================================================

export interface WecomQrStartResult {
  auth_url: string;
  scode: string;
}

export interface WecomQrPollResult {
  status: 'pending' | 'success' | 'expired' | 'error';
  bot_id?: string;
  secret?: string;
  error?: string;
}

export async function wecomQrLoginStart(): Promise<WecomQrStartResult> {
  return invoke('wecom_qr_login_start');
}

export async function wecomQrLoginPoll(scode: string): Promise<WecomQrPollResult> {
  return invoke('wecom_qr_login_poll', { scode });
}

// ============================================================
// POPO 扫码登录
// ============================================================

export interface PopoQrStartResult {
  qr_url: string;
  task_token: string;
  timeout_ms: number;
}

export interface PopoQrPollResult {
  done: boolean;
  app_key?: string;
  app_secret?: string;
  aes_key?: string;
  status?: string;
  error?: string;
}

export async function popoQrLoginStart(): Promise<PopoQrStartResult> {
  return invoke('popo_qr_login_start');
}

export async function popoQrLoginPoll(taskToken: string): Promise<PopoQrPollResult> {
  return invoke('popo_qr_login_poll', { taskToken });
}

// ============================================================
// 网易（NetEase IM/NIM）扫码登录
// ============================================================

export interface NimQrStartResult {
  uuid: string;
  qr_value: string;
  expires_in: number;
}

export interface NimQrPollResult {
  done: boolean;
  app_key?: string;
  account?: string;
  token?: string;
  status?: string;
  error?: string;
}

export async function nimQrLoginStart(): Promise<NimQrStartResult> {
  return invoke('nim_qr_login_start');
}

export async function nimQrLoginPoll(uuid: string): Promise<NimQrPollResult> {
  return invoke('nim_qr_login_poll', { uuid });
}

// ============================================================
// 微信 iLink 扫码登录
// ============================================================

export interface WechatQrStartResult {
  qrcode: string;
  qrcode_url: string;
}

export interface WechatQrPollResult {
  done: boolean;
  status: string;
  token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  error?: string;
}

export async function wechatQrLoginStart(): Promise<WechatQrStartResult> {
  return invoke('wechat_qr_login_start');
}

export async function wechatQrLoginPoll(qrcode: string): Promise<WechatQrPollResult> {
  return invoke('wechat_qr_login_poll', { qrcode });
}

// ============================================================
// IM 连通性测试（通用）
// ============================================================

export interface IMConnectivityCheck {
  code: string;
  level: 'pass' | 'info' | 'warn' | 'fail';
  message: string;
  suggestion?: string;
}

export interface IMConnectivityTestResult {
  platform: string;
  tested_at: number;
  verdict: 'pass' | 'warn' | 'fail';
  checks: IMConnectivityCheck[];
}

export interface IMChannelConfig {
  platform: string;
  token?: string;
  api_secret?: string;
  app_id?: string;
  webhook_url?: string;
  base_url?: string;
  channel_id?: string;
  groups?: string[];
  username?: string;
  auto_reply?: boolean;
  auto_post?: boolean;
  mention_trigger?: boolean;
}

export async function imTestConnection(config: IMChannelConfig): Promise<IMConnectivityTestResult> {
  return invoke('im_test_connection', { config });
}

// ============================================================
// Shell / External Links
// ============================================================

export async function openExternal(url: string): Promise<void> {
  return open(url);
}
