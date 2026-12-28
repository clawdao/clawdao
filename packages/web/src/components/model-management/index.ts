/**
 * v1.0.25 — model-management components barrel (Plan 29)
 *
 * Reusable LLM provider/model add forms. `ApiProviderConfigForm` is
 * shared between Settings → ModelTab "添加大模型" modal and
 * OnboardingWizard Step 3.
 */

export { ApiProviderConfigForm } from './ApiProviderConfigForm';
export type { ApiProviderConfigFormProps } from './ApiProviderConfigForm';

export { OfficialGatewaySwitch } from './OfficialGatewaySwitch';
