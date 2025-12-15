import { useMemo, useState, useEffect, useCallback } from "react";
import "./ChatPanel.css";
import ChatBubble from "./ChatBubble";
import { API_BASE_URL } from "../config";

export default function ChatPanel({
  user,
  roomId,
  chatId,
  initialMessages = [],
  onMessagesUpdate = null,
}) {
  const greeting = useMemo(
    () => ({
      sender: "ai",
      text: `Hey ${user?.name || "there"} — how can I help today?`,
    }),
    [user?.name]
  );
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [typing, setTyping] = useState(false);
  const [status, setStatus] = useState("");
  const [roomError, setRoomError] = useState("");

  const normalizeMessages = useCallback((rawMessages = []) => {
    const withOrder = [...rawMessages]
      .filter((m) => {
        // Filter to show only messages from the current user or AI responses
        if (!m.role && !m.sender) return true; // Keep messages without role info

        const messageRole = m.role || (m.sender === "user" ? "user" : "assistant");

        // Always show AI/assistant messages
        if (messageRole === "assistant" || m.sender === "ai") return true;

        // For user messages, only show if they belong to the current user
        if (messageRole === "user") {
          const messageSenderId = m.user_id || m.sender_id;
          const currentUserId = user?.id;

          // If we can't determine ownership, show it (for backward compatibility)
          if (!messageSenderId || !currentUserId) return true;

          // Check if message belongs to current user
          return messageSenderId === currentUserId ||
                 messageSenderId === `user:${currentUserId}`;
        }

        return true; // Default: show message
      })
      .map((m, idx) => {
        const ts =
          m.created_at ||
          m.createdAt ||
          m.timestamp ||
          m.ts ||
          m.time ||
          m.sent_at ||
          null;
        const parsedTs = ts ? new Date(ts).getTime() : null;

        const role =
          m.role ||
          (m.sender === "user" ? "user" : null) ||
          (m.sender === "ai" ? "assistant" : null) ||
          "assistant";

        return {
          ...m,
          role,
          sender: role === "user" ? "user" : "ai",
          text: m.content ?? m.text ?? m.message ?? "",
          created_at: ts,
          _order: parsedTs ?? idx,
        };
      });

    return withOrder
      .sort((a, b) => (a._order ?? 0) - (b._order ?? 0))
      .map(({ _order, ...rest }) => rest);
  }, [user?.id]);

  const setMessagesAndNotify = useCallback(
    (updater, notify = true) => {
      setMessages((prev) => {
        const nextValue = typeof updater === "function" ? updater(prev) : updater;
        const next = nextValue ?? [];
        if (notify && typeof onMessagesUpdate === "function") {
          onMessagesUpdate(next);
        }
        return next;
      });
    },
    [onMessagesUpdate]
  );

  // Replace history when chat changes
  useEffect(() => {
    console.log(
      "[ChatPanel] Chat/messages changed - chatId:",
      chatId,
      "initialMessages:",
      initialMessages?.length || 0
    );

    // ALWAYS clear / reset when chatId changes
    if (!chatId) {
      console.log("[ChatPanel] No chat selected, showing greeting");
      setMessagesAndNotify([greeting], false);
      return;
    }

    if (Array.isArray(initialMessages) && initialMessages.length > 0) {
      console.log("[ChatPanel] Received", initialMessages.length, "messages from backend");
      const normalized = normalizeMessages(initialMessages);
      console.log("[ChatPanel] Normalized messages:", normalized.length);
      if (normalized.length > 0) {
        setMessagesAndNotify(normalized, false);
      }
    } else {
      // Chat selected but no messages yet
      console.log("[ChatPanel] No messages or waiting for messages");
      setMessagesAndNotify([], false);
    }
  }, [chatId, JSON.stringify(initialMessages), greeting, normalizeMessages, setMessagesAndNotify]);

  // If user isn't loaded yet, show placeholder
  if (!user) {
    return (
      <div className="chat-wrapper">
        <div className="status-bubble">Loading your workspace…</div>
      </div>
    );
  }

  async function send() {
    if (!input.trim()) return;

    if (!chatId && !roomId) {
      setRoomError("No chat is available yet. Try again in a moment.");
      setStatus("Waiting for chat to be ready…");
      return;
    }

    const userMessage = {
      sender: "user",
      text: input,
      role: "user",
      user_id: user.id,
      sender_id: `user:${user.id}`,
      created_at: new Date().toISOString(),
      id: `temp-${Date.now()}`,
    };
    setMessagesAndNotify((prev) => normalizeMessages([...prev, userMessage]));
    setInput("");
    setTyping(true);

    try {
      setStatus("Sending to backend...");
      const target = chatId
        ? `${API_BASE_URL}/api/chats/${chatId}/ask`
        : `${API_BASE_URL}/api/rooms/${roomId}/ask`;
      const res = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          user_id: user.id,
          user_name: user.name,
          content: userMessage.text,
          chat_id: chatId || undefined,
          room_id: roomId || undefined,
          mode: "team",
        }),
      });

      if (!res.ok) {
        const detail = await res.json().catch(() => ({}));
        const msg = detail?.detail || `Request failed (${res.status})`;
        console.error("Ask failed", res.status, msg);
        throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
      }

      const data = await res.json();

      // Backend returns the full conversation for this chat
      const serverMessages = Array.isArray(data?.messages) ? normalizeMessages(data.messages) : [];

      if (serverMessages.length > 0) {
        setMessagesAndNotify(serverMessages, true);
      } else {
        // Fallback if no assistant message
        setMessagesAndNotify(
          (prev) => [
            ...prev,
            { sender: "ai", text: "Okay, noted.", role: "assistant" },
          ],
          true
        );
      }
      
      setStatus("");
    } catch (err) {
      setStatus(`Error: ${err?.message || "Request failed"}`);
      setMessagesAndNotify((prev) => [
        ...prev,
        { sender: "ai", text: "Something went wrong. Try again." },
      ], true);
    } finally {
      setTyping(false);
    }
  }

  const formatStatus = useMemo(
    () => ({
      ask_received: ({ meta }) => `Ask received (${meta?.mode || "team"})`,
      routing_agent: ({ meta }) => `Routing to ${meta?.agent || "agent"}`,
      agent_reply: ({ meta }) => `Reply from ${meta?.agent || "agent"}`,
      team_fanout_start: () => "Querying teammates...",
      synthesizing: () => "Synthesizing responses...",
      synthesis_complete: () => "Synthesis complete",
    }),
    []
  );

  useEffect(() => {
    if ((!roomId && !chatId) || !user?.id) return;

    const params = new URLSearchParams();
    if (chatId) params.set("chat_id", chatId);
    if (roomId) params.set("room_id", roomId);
    params.set("user_id", user.id);

    const url = `${API_BASE_URL}/api/events?${params.toString()}`;

    const source = new EventSource(url);

    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === "status") {
          const formatter = formatStatus[data.step];
          const text = formatter ? formatter(data) : data.step;
          setStatus(text);
        } else if (data.type === "error") {
          setStatus(`Error: ${data.message}`);
        }
      } catch (err) {
        console.error("Error parsing event", err);
      }
    };

    source.onerror = () => {
      setStatus("Disconnected from backend");
    };

    return () => source.close();
  }, [formatStatus, roomId, chatId, user.id]);

  const handleSubmit = (e) => {
    e.preventDefault();
    send();
  };

  return (
    <div className="chat-wrapper">
      <div className="chat-scroll">
        {messages.map((m, i) => (
          <ChatBubble
            key={m.id || m.message_id || m.uuid || `${i}-${m.created_at || ""}`}
            sender={m.sender}
            text={m.text}
          />
        ))}
        {roomError && (
          <div className="status-bubble error">
            <span>{roomError}</span>
          </div>
        )}
        {status && (
          <div className="status-bubble">
            <span>{status}</span>
            <span className="status-dots">
              <span></span>
              <span></span>
              <span></span>
            </span>
          </div>
        )}
      </div>

      <form className="input-container" onSubmit={handleSubmit}>
        <input
          className="chat-input"
          placeholder="Ask Parallel OS..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={!chatId && !roomId}
        />
        <button type="submit" className="chat-send" disabled={!chatId && !roomId}>
          Send
        </button>
      </form>
    </div>
  );
}
