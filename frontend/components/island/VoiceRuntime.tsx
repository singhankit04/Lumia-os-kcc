"use client";

import { useEffect, useRef } from "react";
import { useOS } from "@/hooks/useOS";
import { attachVoiceRuntime, pushToTalk, voiceConfigure } from "@/hooks/useVoice";
import { setOsBridge } from "@/lib/voice/executor";

/**
 * Connects the module-level voice engine to the OS shell: registers the executor's bridge to the
 * `useOS` actions and feeds prefs into the engine. Renders nothing. <DynamicIsland/> mounts it;
 * the Setup Assistant can mount it too (it is reference-counted, so doubles are harmless).
 */
export default function VoiceRuntime() {
  const os = useOS();
  const ref = useRef(os);
  useEffect(() => {
    ref.current = os;
  });

  useEffect(() => {
    setOsBridge({
      launch: (id) => ref.current.launch(id),
      focus: (id) => ref.current.focus(id),
      close: (id) => ref.current.close(id),
      minimize: (id) => ref.current.minimize(id),
      zoom: (id) => ref.current.zoom(id),
      setPref: (p) => ref.current.setPref(p),
      setUI: (p) => ref.current.setUI(p),
      getState: () => ref.current.state,
    });
    const detach = attachVoiceRuntime();
    return () => {
      detach();
      setOsBridge(null);
    };
  }, []);

  // The Assistant's mic orb (and anything else) asks for a talk turn with a window event.
  useEffect(() => {
    const talk = () => pushToTalk();
    window.addEventListener("lumia:voice-toggle", talk);
    return () => window.removeEventListener("lumia:voice-toggle", talk);
  }, []);

  const { hydrated, prefs } = os.state;
  const { setPref } = os;
  const { voiceEnabled, voiceWake, voiceReplies, voiceLang, voiceName, ttsVoice, voiceShortcut, voiceUseWhisper } = prefs;
  useEffect(() => {
    if (!hydrated) return;
    voiceConfigure(
      {
        enabled: voiceEnabled,
        wake: voiceWake,
        replies: voiceReplies,
        lang: voiceLang,
        voiceName,
        ttsVoice,
        shortcut: voiceShortcut || "Alt+Space",
        useWhisper: !!voiceUseWhisper,
      },
      setPref,
    );
  }, [hydrated, voiceEnabled, voiceWake, voiceReplies, voiceLang, voiceName, ttsVoice, voiceShortcut, voiceUseWhisper, setPref]);

  return null;
}
