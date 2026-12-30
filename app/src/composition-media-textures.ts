// Uploads media clips' frames, from video elements or decoded images,
// into their sources' textures.

import { fitTextureSize } from "./composition-texture-size.ts";
import {
  getOrCreateTexture,
  type SourceTextures,
} from "./composition-texture-store.ts";
import {
  type ImageFrame,
  type ImageMediaRef,
  imageFrameAt,
} from "./image-media-frames.ts";
import { createTextCanvas } from "./text-render.ts";

// While playing, a video's frame callbacks name each new frame. When they
// have not run for this long, its time names the frame instead.
const FRAME_CALLBACK_STALE_MS = 200;

// How many frames each video has presented, and when it last did, from its
// frame callbacks.
type PresentedFrames = { count: number; at: number };
const presentedFrames = new WeakMap<HTMLVideoElement, PresentedFrames>();

function watchPresentedFrames(element: HTMLVideoElement) {
  const known = presentedFrames.get(element);
  if (known) {
    return known;
  }
  const watched: PresentedFrames = {
    count: -1,
    at: Number.NEGATIVE_INFINITY,
  };
  presentedFrames.set(element, watched);
  if (typeof element.requestVideoFrameCallback === "function") {
    const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
      watched.count = metadata.presentedFrames;
      watched.at = performance.now();
      element.requestVideoFrameCallback(onFrame);
    };
    element.requestVideoFrameCallback(onFrame);
  }
  return watched;
}

// The time that, with its source and presented-frame count, names the
// frame `element` shows: -1 while it plays, as its frame callbacks count
// each new frame and a draw between two frames names the same one; its
// time when paused or without callbacks. The count also catches a frame
// presented late after a seek. These are compared field by field, so no
// name is built each draw.
function presentedFrameTime(
  element: HTMLVideoElement,
  watched: PresentedFrames,
) {
  return !element.paused &&
    performance.now() - watched.at < FRAME_CALLBACK_STALE_MS
    ? -1
    : element.currentTime;
}

// Uploads the media element's current frame into the source's texture,
// unless it already holds that frame. Storage is allocated once per video
// size and each frame written into it. Returns undefined when the element
// has never had a frame to show.
export function uploadVideoTexture(
  textures: SourceTextures,
  sourceKey: string,
  media: { width?: number; height?: number },
  mediaElement: HTMLVideoElement,
) {
  const { gl } = textures;
  const texture = getOrCreateTexture(textures, sourceKey);
  let upload = textures.videoUploads.get(sourceKey);
  if (!upload) {
    upload = { width: 0, height: 0, source: null, count: 0, time: 0 };
    textures.videoUploads.set(sourceKey, upload);
  }
  const hasDecodedFrame =
    mediaElement.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
    (mediaElement.videoWidth > 0 || Boolean(media.width)) &&
    (mediaElement.videoHeight > 0 || Boolean(media.height));

  if (hasDecodedFrame) {
    textures.readyTextureIds.add(sourceKey);
  } else if (!textures.readyTextureIds.has(sourceKey)) {
    return undefined;
  }

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  if (!hasDecodedFrame) {
    return texture;
  }

  const watched = watchPresentedFrames(mediaElement);
  const source = mediaElement.currentSrc || mediaElement.src;
  const time = presentedFrameTime(mediaElement, watched);
  const { videoWidth: width, videoHeight: height } = mediaElement;
  if (upload.width !== width || upload.height !== height) {
    if (width > 0 && height > 0) {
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
    }
    upload.width = width;
    upload.height = height;
    upload.source = null;
  } else if (
    upload.source === source &&
    upload.count === watched.count &&
    upload.time === time
  ) {
    return texture;
  }

  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
  if (width > 0 && height > 0) {
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      mediaElement,
    );
  } else {
    // Without a known size the frame sets the storage's size itself.
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      mediaElement,
    );
  }
  // Mid-seek the element may still show the frame it is leaving.
  upload.source = mediaElement.seeking ? null : source;
  upload.count = watched.count;
  upload.time = time;
  return texture;
}

// The pixel size of an image frame's picture: the frame's, else the
// picture's own.
function frameSourceSize(frame: ImageFrame) {
  const image = frame.image as { width?: number; height?: number };
  return {
    width: frame.width || Number(image.width) || 0,
    height: frame.height || Number(image.height) || 0,
  };
}

// The picture to upload for `frame`: the frame's own, or, when it is larger
// than the context's largest texture, a copy scaled down to fit, as an
// upload past that size fails and leaves the texture empty (#2439).
function fittedFrameImage(gl: WebGLRenderingContext, frame: ImageFrame) {
  const { width, height } = frameSourceSize(frame);
  const fitted = fitTextureSize(gl, width, height);
  if (fitted.factor >= 1) {
    return frame.image;
  }
  const canvas = createTextCanvas(fitted.width, fitted.height);
  const context = canvas?.getContext("2d") as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null
    | undefined;
  if (!(canvas && context)) {
    return frame.image;
  }
  context.drawImage(
    frame.image as CanvasImageSource,
    0,
    0,
    fitted.width,
    fitted.height,
  );
  return canvas;
}

// Uploads an image clip's frame into the source's texture, unless it
// already holds that frame.
function uploadImageTexture(
  textures: SourceTextures,
  sourceKey: string,
  frame: ImageFrame,
) {
  const { gl } = textures;
  const texture = getOrCreateTexture(textures, sourceKey);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  if (textures.imageUploads.get(sourceKey) !== frame.image) {
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      fittedFrameImage(gl, frame),
    );
    textures.imageUploads.set(sourceKey, frame.image);
  }
  return texture;
}

export type MediaSource = {
  sourceKey: string;
  media: { width?: number; height?: number } & Partial<
    ImageMediaRef & { kind: string }
  >;
  mediaTime?: number;
};

// The image frame `entry` shows, if it is an image clip whose image has
// loaded.
export function imageFrameOf({ media, mediaTime }: MediaSource) {
  return media.kind === "image" && media.previewUrl
    ? imageFrameAt(
        { previewUrl: media.previewUrl, name: media.name ?? "" },
        mediaTime ?? 0,
      )
    : undefined;
}

/**
 * The texture a media clip draws, its image's frame or its video element's,
 * and the size of its picture: the frame's, else the media's, else
 * `fallback`. Undefined while it has nothing to show.
 */
export function uploadMediaTexture(
  textures: SourceTextures,
  entry: MediaSource,
  mediaElement: HTMLMediaElement | undefined,
  fallback: { width: number; height: number },
) {
  const frame = imageFrameOf(entry);
  if (frame) {
    return {
      texture: uploadImageTexture(textures, entry.sourceKey, frame),
      width: frame.width || entry.media.width || fallback.width,
      height: frame.height || entry.media.height || fallback.height,
    };
  }
  if (!(mediaElement instanceof HTMLVideoElement)) {
    return undefined;
  }
  const texture = uploadVideoTexture(
    textures,
    entry.sourceKey,
    entry.media,
    mediaElement,
  );
  return (
    texture && {
      texture,
      width: mediaElement.videoWidth || entry.media.width || fallback.width,
      height: mediaElement.videoHeight || entry.media.height || fallback.height,
    }
  );
}
