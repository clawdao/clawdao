/**
 * Marketplace API service for browsing, downloading, and installing
 * character/team templates and agents.
 *
 * Revenue split: 70% creator / 30% platform
 */
export const MARKETPLACE_SPLIT = {
  creator: 0.7,
  platform: 0.3,
};

export interface MarketplaceItem {
  id: string;
  name: string;
  description: string;
  type: 'character' | 'team' | 'agent' | 'skill';
  version: string;
  author: string;
  price: number;
  downloadCount: number;
  rating: number;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  manifestUrl?: string;
  screenshotUrls?: string[];
}

export interface DownloadResult {
  itemId: string;
  success: boolean;
  error?: string;
  installedPath?: string;
}

/**
 * Simulated marketplace API.
 * In production, this would connect to a remote marketplace registry.
 */
export const MarketplaceAPI = {
  /**
   * List available items, optionally filtered by type.
   */
  async list(_type?: string): Promise<MarketplaceItem[]> {
    // Simulated delay
    await new Promise((r) => setTimeout(r, 300));
    return [];
  },

  /**
   * Search marketplace items.
   */
  async search(_query: string): Promise<MarketplaceItem[]> {
    await new Promise((r) => setTimeout(r, 200));
    return [];
  },

  /**
   * Get item details.
   */
  async get(_id: string): Promise<MarketplaceItem | null> {
    await new Promise((r) => setTimeout(r, 200));
    return null;
  },

  /**
   * Download and install an item.
   */
  async download(itemId: string): Promise<DownloadResult> {
    try {
      // In production, this would download from remote and install locally
      console.log(`[MarketplaceAPI] Downloading item ${itemId}`);
      await new Promise((r) => setTimeout(r, 1000));
      return {
        itemId,
        success: true,
        installedPath: `/marketplace/${itemId}`,
      };
    } catch (err: any) {
      return {
        itemId,
        success: false,
        error: err?.message || 'Download failed',
      };
    }
  },

  /**
   * Calculate creator earnings for a given price.
   */
  calculateCreatorEarnings(price: number): number {
    return price * MARKETPLACE_SPLIT.creator;
  },

  /**
   * Calculate platform earnings for a given price.
   */
  calculatePlatformEarnings(price: number): number {
    return price * MARKETPLACE_SPLIT.platform;
  },
};
