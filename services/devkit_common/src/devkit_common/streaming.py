"""Close upstream iterators when a downstream response is interrupted."""

from collections.abc import AsyncIterator, Mapping

from anyio import CancelScope
from starlette.responses import StreamingResponse
from starlette.types import Send


async def close_stream(stream: AsyncIterator[object]) -> None:
    """Close a generator or an iterator with an optional async close method."""
    close = getattr(stream, "aclose", None)
    if close is not None:
        with CancelScope(shield=True):
            await close()


class ClosingStreamingResponse(StreamingResponse):
    """Close the response iterator even when sending a yielded chunk fails."""

    def __init__(
        self, content: AsyncIterator[str], *, media_type: str, headers: Mapping[str, str]
    ) -> None:
        self._content = content
        super().__init__(content, media_type=media_type, headers=headers)

    async def stream_response(self, send: Send) -> None:
        try:
            await super().stream_response(send)
        finally:
            await close_stream(self._content)
