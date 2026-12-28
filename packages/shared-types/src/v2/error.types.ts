export interface AppError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  retryable: boolean;
}

export const ERRORS = {
  EMPLOYEE_NOT_FOUND: { code: 'EMPLOYEE_NOT_FOUND', message: 'Employee not found', retryable: false },
  EMPLOYEE_BUSY: { code: 'EMPLOYEE_BUSY', message: 'Employee is busy', retryable: true },
  DIRECTOR_NOT_AVAILABLE: { code: 'DIRECTOR_NOT_AVAILABLE', message: 'Director (CEO) not available', retryable: true },
  TASK_TIMEOUT: { code: 'TASK_TIMEOUT', message: 'Task execution timed out', retryable: true },
  TASK_NOT_FOUND: { code: 'TASK_NOT_FOUND', message: 'Task not found', retryable: false },
  CAPABILITY_NOT_FOUND: { code: 'CAPABILITY_NOT_FOUND', message: 'Capability not found', retryable: false },
  ORG_NOT_FOUND: { code: 'ORG_NOT_FOUND', message: 'Organization not found', retryable: false },
  STAGE_SCENE_NOT_FOUND: { code: 'STAGE_SCENE_NOT_FOUND', message: 'Stage scene not found', retryable: false },
  TURN_INVALID_TRANSITION: { code: 'TURN_INVALID_TRANSITION', message: 'Invalid turn state transition', retryable: false },
  PERMISSION_DENIED: { code: 'PERMISSION_DENIED', message: 'Permission denied', retryable: false },

  // Adapter error codes — see AdapterContract for usage contract
  ADAPTER_NOT_DETECTED: { code: 'ADAPTER_NOT_DETECTED', message: 'Adapter agent not detected on system', retryable: false },
  ADAPTER_INSTALL_FAILED: { code: 'ADAPTER_INSTALL_FAILED', message: 'Adapter agent installation failed', retryable: true },
  ADAPTER_CONFIG_ERROR: { code: 'ADAPTER_CONFIG_ERROR', message: 'Adapter configuration is invalid or missing', retryable: false },
  ADAPTER_START_FAILED: { code: 'ADAPTER_START_FAILED', message: 'Adapter failed to start', retryable: true },
  ADAPTER_EXECUTION_ERROR: { code: 'ADAPTER_EXECUTION_ERROR', message: 'Adapter task execution failed', retryable: false },
  ADAPTER_BUS_REGISTRATION_FAILED: { code: 'ADAPTER_BUS_REGISTRATION_FAILED', message: 'Adapter bus registration failed', retryable: true },
  ADAPTER_TIMEOUT: { code: 'ADAPTER_TIMEOUT', message: 'Adapter operation timed out', retryable: true },
  ADAPTER_INSTANCE_NOT_FOUND: { code: 'ADAPTER_INSTANCE_NOT_FOUND', message: 'Adapter instance not found', retryable: false },
} satisfies Record<string, AppError>;
