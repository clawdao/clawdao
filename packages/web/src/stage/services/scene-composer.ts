/**
 * SceneComposer — canvas-based scene composition for live streaming.
 *
 * Draw order: background → digital human → camera (PiP) → text overlay.
 * The composed canvas can be captured as a MediaStream for RTMP push.
 */
export class SceneComposer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private animFrameId: number | null = null;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private fps = 30;

  // Background
  private backgroundImage: HTMLImageElement | null = null;
  private backgroundUrl: string | null = null;

  // Digital human layer
  private dhVideo: HTMLVideoElement | null = null;
  private dhRect = { x: 0, y: 0, w: 0, h: 0 };

  // Camera PiP layer
  private cameraVideo: HTMLVideoElement | null = null;
  private cameraRect = { x: 0, y: 0, w: 0, h: 0 };

  // Text overlay
  private overlayText = '';
  private overlayTextX = 0;
  private overlayTextY = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to get 2D rendering context from canvas');
    }
    this.ctx = ctx;
  }

  /**
   * Set background image from URL.
   */
  setBackground(url: string): void {
    if (this.backgroundUrl === url && this.backgroundImage) {
      return; // Already loaded
    }
    this.backgroundUrl = url;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      this.backgroundImage = img;
    };
    img.onerror = () => {
      console.warn('[SceneComposer] Failed to load background image:', url);
    };
    img.src = url;
  }

  /**
   * Add digital human video layer.
   */
  addDigitalHumanLayer(
    videoElement: HTMLVideoElement,
    x: number,
    y: number,
    w: number,
    h: number,
  ): void {
    this.dhVideo = videoElement;
    this.dhRect = { x, y, w, h };
  }

  /**
   * Add camera PiP layer.
   */
  addCameraLayer(
    videoElement: HTMLVideoElement,
    x: number,
    y: number,
    w: number,
    h: number,
  ): void {
    this.cameraVideo = videoElement;
    this.cameraRect = { x, y, w, h };
  }

  /**
   * Add text overlay (subtitle text).
   */
  addTextOverlay(text: string, x: number, y: number): void {
    this.overlayText = text;
    this.overlayTextX = x;
    this.overlayTextY = y;
  }

  /**
   * Start the render loop.
   */
  start(fps = 30): void {
    if (this.running) return;
    this.running = true;
    this.fps = fps;

    const interval = 1000 / fps;

    // Use setInterval for consistent frame rate; more reliable than rAF for
    // canvas capture streaming when the tab isn't in focus.
    this.intervalId = setInterval(() => {
      this.renderFrame();
    }, interval);

    // Also keep rAF for smooth rendering when tab is visible
    const loop = () => {
      if (!this.running) return;
      this.renderFrame();
      this.animFrameId = requestAnimationFrame(loop);
    };
    this.animFrameId = requestAnimationFrame(loop);
  }

  /**
   * Stop the render loop.
   */
  stop(): void {
    this.running = false;
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  /**
   * Get the composed canvas element.
   */
  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  /**
   * Get a MediaStream from the canvas for streaming/recording.
   */
  getStream(): MediaStream {
    return this.canvas.captureStream(this.fps);
  }

  /**
   * Clear all layers and reset state.
   */
  reset(): void {
    this.stop();
    this.backgroundImage = null;
    this.backgroundUrl = null;
    this.dhVideo = null;
    this.cameraVideo = null;
    this.overlayText = '';
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  // ─── Private render ──────────────────────────────────────────────────────

  private renderFrame(): void {
    const { canvas, ctx } = this;
    const w = canvas.width;
    const h = canvas.height;

    // 1. Clear
    ctx.clearRect(0, 0, w, h);

    // 2. Background
    this.drawBackground(ctx, w, h);

    // 3. Digital human
    this.drawDigitalHuman(ctx);

    // 4. Camera PiP
    this.drawCamera(ctx);

    // 5. Text overlay
    this.drawText(ctx);
  }

  private drawBackground(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    if (this.backgroundImage) {
      ctx.drawImage(this.backgroundImage, 0, 0, w, h);
    } else {
      // Default dark background
      ctx.fillStyle = '#1a1a2e';
      ctx.fillRect(0, 0, w, h);
    }
  }

  private drawDigitalHuman(ctx: CanvasRenderingContext2D): void {
    if (!this.dhVideo) return;
    const { x, y, w, h } = this.dhRect;
    try {
      ctx.drawImage(this.dhVideo, x, y, w, h);
    } catch {
      // Video may not be ready yet — skip
    }
  }

  private drawCamera(ctx: CanvasRenderingContext2D): void {
    if (!this.cameraVideo) return;
    const { x, y, w, h } = this.cameraRect;

    try {
      // Draw camera frame with rounded corners
      ctx.save();

      // Border
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);

      // Clip to rounded rect
      const r = 8;
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
      ctx.clip();

      ctx.drawImage(this.cameraVideo, x, y, w, h);
      ctx.restore();
    } catch {
      // Video may not be ready yet — skip
    }
  }

  private drawText(ctx: CanvasRenderingContext2D): void {
    if (!this.overlayText) return;

    ctx.save();
    ctx.font = '24px sans-serif';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    // Text shadow for readability
    ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 2;

    ctx.fillText(this.overlayText, this.overlayTextX, this.overlayTextY);
    ctx.restore();
  }
}
