/**
 * Structural provider ports for the generation workflow. Mirrors
 * @amolos/integrations media providers without creating a package cycle
 * (integrations depends on content, not the other way around).
 */
export interface ImageProviderPort {
  info(): { name: string; status: string; costClass: string };
  capabilities(): { textToImage: boolean };
  generateImage(req: {
    prompt: string;
    size?: string;
    outputPath: string;
    idempotencyKey: string;
    correlationId: string;
  }): Promise<{ assetPath: string; size: string | null; provider: string; providerJobId: string | null }>;
}

export interface VideoProviderPort {
  info(): { name: string; status: string; costClass: string };
  capabilities(): { textToVideo: boolean };
  generateVideo(req: {
    prompt: string;
    durationSeconds?: number;
    imageUrl?: string;
    withAudio?: boolean;
    outputPath: string;
    idempotencyKey: string;
    correlationId: string;
  }): Promise<{ assetPath: string; videoUrl: string | null; durationSeconds: number | null; provider: string; providerJobId: string | null }>;
}

export type ImageProvider = ImageProviderPort;
export type VideoProvider = VideoProviderPort;
