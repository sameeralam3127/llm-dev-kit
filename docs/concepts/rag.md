# How retrieval-augmented generation works

Retrieval-augmented generation (RAG) gives a language model passages from your
documents before it answers. LLM Dev Kit prepares the documents when you upload
them and looks up relevant passages when you ask a question.

This guide follows the current `rag-service` implementation. The
[architecture guide](../ARCHITECTURE.md) describes the other services and how a
request reaches them.

## When you upload a PDF

1. **Load the text.** The [PDF upload handler](../../services/rag_service/src/rag_service/main.py)
   reads the file and calls the [PDF loader](../../services/plugins/loader_pdf).
   The loader extracts text from the document's pages.
2. **Split the text.** The [fixed-window chunker](../../services/plugins/chunker_fixed)
   splits the text into smaller, overlapping chunks. Overlap helps keep nearby
   words together when a sentence crosses a chunk boundary.
3. **Embed and store the chunks.** The
   [upload handler](../../services/rag_service/src/rag_service/main.py) asks the
   [LLM client](../../services/rag_service/src/rag_service/llm_client.py) to
   turn each chunk into an embedding, a list of numbers used for comparison.
   The handler stores the text, its embedding and available metadata in the
   vector store. It then updates the cache revision so a new question can
   use the updated collection.

## When you ask a question

1. **Check the cache and embed the question.** The
   [RAG pipeline](../../services/rag_service/src/rag_service/chat.py) looks for
   a saved answer for the question, model and current collection revision.
   On a cache miss, it embeds the latest question. The conversation history
   can be included in the prompt, while the lookup uses the latest question.
2. **Retrieve matching passages.** The
   [retriever](../../services/rag_service/src/rag_service/retrieval.py) searches
   the document collection with the question embedding and takes the text of
   the closest results. It asks for up to three results by default.
3. **Build the prompt.** The
   [prompt builder](../../services/rag_service/src/rag_service/prompts.py)
   adds the retrieved text and asks the model to use it and cite specific
   passages when possible. An empty result uses the regular chat prompt.
   A vector-store error propagates as an error.
4. **Generate the answer.** The
   [pipeline](../../services/rag_service/src/rag_service/chat.py) sends the
   prompt to the model through the
   [LLM client](../../services/rag_service/src/rag_service/llm_client.py).
   The regular chat endpoint can also return the retrieved text so you can
   compare it with the answer. A cached answer from this endpoint returns
   without passages because it skips retrieval.

For example, if you ask how long a refund takes, the retriever may find a
passage about refund processing. The model uses that passage to write its
answer. Compare the answer with the passage when the exact wording matters.
