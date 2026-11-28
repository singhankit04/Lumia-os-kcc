"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { probeDuration, secondsToFrames } from "@/lib/video/helpers";
import { addItem, makeAudio, makeImage, makeVideo } from "@/lib/video/ops";
import type { MediaAsset } from "@/lib/video/types";
import { useTimelineStore } from "./useTimelineStore";

export interface AssetsApi {
  assets: MediaAsset[];
  /** `asset:<id>` → signed URL, for the Remotion preview. */
  urls: Record<string, string>;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  upload: (file: File) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

export function useAssets(): AssetsApi {
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setAssets(await api.get<MediaAsset[]>("/api/assets"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load media");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let live = true;
    api
      .get<MediaAsset[]>("/api/assets")
      .then((a) => {
        if (!live) return;
        setAssets(a);
        setError(null);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!live) return;
        setError(e instanceof Error ? e.message : "Could not load media");
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);

  const upload = useCallback(
    async (file: File) => {
      const kind = file.type.startsWith("video/") ? "video" : file.type.startsWith("audio/") ? "audio" : file.type.startsWith("image/") ? "image" : "file";
      const form = new FormData();
      form.append("file", file);
      await api.post<MediaAsset>(`/api/assets?kind=${kind}`, form);
      await refresh();
    },
    [refresh],
  );

  const remove = useCallback(
    async (id: string) => {
      await api.del(`/api/assets/${id}`);
      await refresh();
    },
    [refresh],
  );

  const urls: Record<string, string> = {};
  for (const a of assets) urls[a.id] = a.url;
  return { assets, urls, loading, error, refresh, upload, remove };
}

/** Add a library asset to the timeline at `frame` (probing media duration; images default to 5s). */
export async function addAssetAt(asset: MediaAsset, frame: number, trackId?: string): Promise<string | null> {
  const store = useTimelineStore.getState();
  const tl = store.timeline;
  if (!tl || asset.kind === "file") return null;
  const src = `asset:${asset.id}`;
  let dur = secondsToFrames(5, tl.fps);
  if (asset.kind === "video" || asset.kind === "audio") {
    const secs = await probeDuration(asset.url, asset.kind);
    if (secs) dur = secondsToFrames(secs, tl.fps);
  }
  const item = asset.kind === "video" ? makeVideo(src, frame, dur) : asset.kind === "audio" ? makeAudio(src, frame, dur) : makeImage(src, frame, dur);
  // Re-read: the probe was async and the timeline may have changed meanwhile.
  const latest = useTimelineStore.getState().timeline;
  if (!latest) return null;
  const res = addItem(latest, item, trackId);
  store.commit(res.tl);
  store.select(item.id);
  return item.id;
}
