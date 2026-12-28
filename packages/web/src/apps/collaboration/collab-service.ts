/**
 * Collaboration Service (stub).
 * Provides team collaboration features including session sharing,
 * co-editing, and real-time collaboration.
 */
export interface CollaborationSession {
  id: string;
  name: string;
  orgId: string;
  createdBy: string;
  participants: string[];
  createdAt: string;
  updatedAt: string;
}

export class CollaborationService {
  private sessions: Map<string, CollaborationSession> = new Map();

  /**
   * Create a new collaboration session.
   */
  async create(data: {
    name: string;
    orgId: string;
    createdBy: string;
  }): Promise<CollaborationSession> {
    const session: CollaborationSession = {
      id: `collab-${Date.now()}`,
      name: data.name,
      orgId: data.orgId,
      createdBy: data.createdBy,
      participants: [data.createdBy],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    this.sessions.set(session.id, session);
    console.log(`[Collab] Created session ${session.id}`);
    return session;
  }

  /**
   * Invite a user to a collaboration session.
   */
  async invite(sessionId: string, userId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    if (!session.participants.includes(userId)) {
      session.participants.push(userId);
      session.updatedAt = new Date().toISOString();
    }
    return true;
  }

  /**
   * Remove a user from a collaboration session.
   */
  async removeUser(sessionId: string, userId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    session.participants = session.participants.filter(
      (p) => p !== userId
    );
    session.updatedAt = new Date().toISOString();
    return true;
  }

  /**
   * Get a collaboration session by ID.
   */
  async getSession(sessionId: string): Promise<CollaborationSession | null> {
    return this.sessions.get(sessionId) || null;
  }

  /**
   * List all sessions for an org.
   */
  async listSessions(orgId: string): Promise<CollaborationSession[]> {
    return Array.from(this.sessions.values()).filter(
      (s) => s.orgId === orgId
    );
  }

  /**
   * Delete a collaboration session.
   */
  async deleteSession(sessionId: string): Promise<boolean> {
    return this.sessions.delete(sessionId);
  }
}
