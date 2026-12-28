/**
 * 任务存储服务
 */

import { localStore } from '../store';
import type { Task, TaskStatus } from './types';

const TASKS_KEY = 'tasks';

class TaskStore {
  private tasks: Task[] = [];
  private initialized = false;

  /**
   * 初始化任务存储
   */
  async init(): Promise<void> {
    if (this.initialized) return;

    try {
      const tasks = await localStore.getItem<Task[]>(TASKS_KEY);
      this.tasks = tasks || [];
      this.initialized = true;
      console.log('[TaskStore] Initialized with', this.tasks.length, 'tasks');
    } catch (error) {
      console.error('[TaskStore] Failed to initialize:', error);
      this.tasks = [];
      this.initialized = true;
    }
  }

  /**
   * 保存任务列表
   */
  private async saveTasks(): Promise<void> {
    await localStore.setItem(TASKS_KEY, this.tasks);
  }

  /**
   * 添加任务
   */
  async addTask(task: Omit<Task, 'id' | 'createdAt' | 'updatedAt'>): Promise<Task> {
    const now = new Date().toISOString();
    const newTask: Task = {
      ...task,
      id: `task-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      createdAt: now,
      updatedAt: now,
    };

    this.tasks.push(newTask);
    await this.saveTasks();
    return newTask;
  }

  /**
   * 获取所有任务
   */
  getAllTasks(): Task[] {
    return this.tasks;
  }

  /**
   * 按状态获取任务
   */
  getTasksByStatus(status: TaskStatus): Task[] {
    return this.tasks.filter((t) => t.status === status);
  }

  /**
   * 更新任务
   */
  async updateTask(id: string, updates: Partial<Task>): Promise<Task | undefined> {
    const index = this.tasks.findIndex((t) => t.id === id);
    if (index === -1) return undefined;

    this.tasks[index] = {
      ...this.tasks[index],
      ...updates,
      updatedAt: new Date().toISOString(),
    };

    await this.saveTasks();
    return this.tasks[index];
  }

  /**
   * 删除任务
   */
  async deleteTask(id: string): Promise<boolean> {
    const index = this.tasks.findIndex((t) => t.id === id);
    if (index === -1) return false;

    this.tasks.splice(index, 1);
    await this.saveTasks();
    return true;
  }

  /**
   * 完成任务
   */
  async completeTask(id: string): Promise<Task | undefined> {
    return this.updateTask(id, {
      status: 'completed',
      completedAt: new Date().toISOString(),
    });
  }

  /**
   * 获取统计
   */
  getStats(): { total: number; pending: number; inProgress: number; completed: number } {
    return {
      total: this.tasks.length,
      pending: this.tasks.filter((t) => t.status === 'pending').length,
      inProgress: this.tasks.filter((t) => t.status === 'in_progress').length,
      completed: this.tasks.filter((t) => t.status === 'completed').length,
    };
  }

  /**
   * 清空已完成任务
   */
  async clearCompleted(): Promise<number> {
    const count = this.tasks.filter((t) => t.status === 'completed').length;
    this.tasks = this.tasks.filter((t) => t.status !== 'completed');
    await this.saveTasks();
    return count;
  }
}

// 单例
export const taskStore = new TaskStore();
