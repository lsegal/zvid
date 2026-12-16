// The effect chain's render targets: the scene target and the pools of
// layer, ping-pong, stage, readback, mask and arrangement targets.
import { renderStats } from "../render-stats.ts";
import {
  bucketTargetSize,
  type RenderTarget,
  TARGET_SIZE_BUCKET,
  TargetPool,
  targetRegion,
} from "./targets.ts";

function createTarget(
  gl: WebGLRenderingContext,
  width: number,
  height: number,
): RenderTarget {
  renderStats.targetAllocations++;
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  if (!texture || !framebuffer) {
    throw new Error("Failed to allocate WebGL effect framebuffer.");
  }

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    width,
    height,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null,
  );
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    texture,
    0,
  );
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
    throw new Error(`WebGL effect framebuffer is incomplete (${status}).`);
  }

  return { framebuffer, texture, width, height };
}

// Whether a pooled set of targets fits `count` pictures of `width` ×
// `height`, exactly that size when `exact`.
function fitting(count: number, width: number, height: number, exact: boolean) {
  return (set: RenderTarget[]) => {
    const [target] = set;
    if (set.length < count) {
      return false;
    }
    return exact
      ? target.width === width && target.height === height
      : target.width >= width && target.height >= height;
  };
}

// The pool in `pools` under `key`, made on first use.
function poolFor(
  pools: Map<number, TargetPool>,
  key: number,
  release: (targets: RenderTarget[]) => void,
) {
  let pool = pools.get(key);
  if (!pool) {
    pool = new TargetPool(release);
    pools.set(key, pool);
  }
  return pool;
}

export class ChainTargets {
  readonly gl: WebGLRenderingContext;
  private readonly maxTextureSize: number;
  private readonly release: (targets: RenderTarget[]) => void;
  readonly pingPong: TargetPool;
  readonly stage: TargetPool;
  readonly analysis: TargetPool;
  private readonly layer: TargetPool;
  // One pool per slot, since a mask is carried between surfaces through
  // targets of its own and a masked Target draws its mask while the one it
  // is drawn into is still in use.
  private readonly mask = new Map<number, TargetPool>();
  // One pool per Order nesting depth, since an arrangement draws into its
  // own target while the one it sits in is still in use.
  private readonly arrangement = new Map<number, TargetPool>();
  private scene: RenderTarget | null = null;
  // Allocates pooled targets at exactly each picture's size and reuses one
  // only for a picture of that size, as targets were before pooling.
  exact = false;

  constructor(gl: WebGLRenderingContext) {
    this.gl = gl;
    this.maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
    this.release = (targets: RenderTarget[]) => {
      for (const target of targets) {
        this.deleteTarget(target);
      }
    };
    this.pingPong = new TargetPool(this.release);
    this.stage = new TargetPool(this.release);
    this.analysis = new TargetPool(this.release);
    this.layer = new TargetPool(this.release);
  }

  getScene(width: number, height: number) {
    const scene = this.scene;
    if (scene?.width === width && scene.height === height) {
      return scene;
    }
    if (scene) {
      this.deleteTarget(scene);
    }
    this.scene = createTarget(this.gl, width, height);
    return this.scene;
  }

  getLayer(width: number, height: number) {
    return this.corner(this.layer, width, height);
  }

  getMask(width: number, height: number, slot: number) {
    return this.corner(poolFor(this.mask, slot, this.release), width, height);
  }

  getArrangement(depth: number, width: number, height: number) {
    const pool = poolFor(this.arrangement, depth, this.release);
    return this.corner(pool, width, height);
  }

  // `count` targets from `pool` with room for a `width` × `height` picture.
  get(pool: TargetPool, width: number, height: number, count: number) {
    const bucket = this.exact ? 1 : TARGET_SIZE_BUCKET;
    const bucketWidth = bucketTargetSize(width, this.maxTextureSize, bucket);
    const bucketHeight = bucketTargetSize(height, this.maxTextureSize, bucket);
    return pool.get(fitting(count, width, height, this.exact), () =>
      Array.from({ length: count }, () =>
        createTarget(this.gl, bucketWidth, bucketHeight),
      ),
    );
  }

  releaseAll() {
    this.pingPong.clear();
    this.stage.clear();
    this.analysis.clear();
    this.layer.clear();
    for (const pool of this.mask.values()) {
      pool.clear();
    }
    this.mask.clear();
    for (const pool of this.arrangement.values()) {
      pool.clear();
    }
    this.arrangement.clear();
    if (this.scene) {
      this.deleteTarget(this.scene);
      this.scene = null;
    }
  }

  // A target from `pool` and its `width` × `height` corner.
  private corner(pool: TargetPool, width: number, height: number) {
    const [target] = this.get(pool, width, height, 1);
    return {
      framebuffer: target.framebuffer,
      region: targetRegion(target, width, height),
    };
  }

  private deleteTarget(target: RenderTarget) {
    this.gl.deleteFramebuffer(target.framebuffer);
    this.gl.deleteTexture(target.texture);
  }
}
