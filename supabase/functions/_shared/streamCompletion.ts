// HTTP EOF alone does not confirm that the provider finished the response.
export function streamCompletion() {
  let finished = false;
  let failed = false;
  return {
    observe(payload: string) {
      if (payload === '[DONE]') {
        finished = true;
        return;
      }
      if (!payload) return;
      try {
        const event = JSON.parse(payload);
        const reason = event.choices?.[0]?.finish_reason ?? event.delta?.stop_reason;
        if (event.error || event.type === 'error' ||
          (reason && !['stop', 'end_turn', 'stop_sequence'].includes(reason))) failed = true;
        if (event.done === true || event.type === 'message_stop' || reason === 'stop') finished = true;
      } catch {
        failed = true;
      }
    },
    complete: () => finished && !failed,
  };
}
