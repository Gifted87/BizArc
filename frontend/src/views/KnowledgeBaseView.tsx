import React, { useCallback, useEffect, useState } from "react";
import {
  Badge,
  Banner,
  Button,
  CopyChip,
  EmptyState,
  Field,
  Meter,
  Panel,
  Select,
  Skeleton,
  Tabs,
  TextInput,
  type Tone,
} from "../primitives";
import {
  createMemoryDocument,
  deleteMemoryDocument,
  listMemoryDocuments,
  searchMemoryDocuments,
  seedMemoryDocuments,
  type MemoryDocType,
  type MemoryDocumentDto,
  type MemorySearchHitDto,
} from "../api/swarmPhase5Api";
import { useAuth } from "../context/AuthContext";
import { useTreasury } from "../context/TreasuryContext";

const READ_ONLY_ROLES = new Set(["VIEWER", "AUDITOR", "AUDITOR_VIEWER"]);
const DELETE_ALLOWED_ROLES = new Set(["OWNER", "ADMIN", "TREASURY_MANAGER", "MASTER_ADMIN"]);

type DocTypeFilter = "ALL" | MemoryDocType;

const DOC_TYPE_OPTIONS: Array<{ value: DocTypeFilter; label: string }> = [
  { value: "ALL", label: "All Document Types" },
  { value: "PO", label: "Purchase Orders (PO)" },
  { value: "RECEIPT", label: "Goods Receipts (RECEIPT)" },
  { value: "CONTRACT", label: "Vendor Contracts (CONTRACT)" },
  { value: "POLICY", label: "Treasury Policies (POLICY)" },
  { value: "OTHER", label: "Other Documents (OTHER)" },
];

const DOC_TYPE_TONES: Record<string, Tone> = {
  PO: "info",
  RECEIPT: "auto",
  CONTRACT: "invested",
  POLICY: "gate",
  OTHER: "neutral",
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function KnowledgeBaseView() {
  const { role, demoMode } = useAuth();
  const { currentUser } = useTreasury();

  const resolvedRole = (role || currentUser?.role || "").trim().toUpperCase();
  const isReadOnlyRole = !demoMode && (!resolvedRole || READ_ONLY_ROLES.has(resolvedRole));
  const canDeleteDocument =
    demoMode || (!isReadOnlyRole && DELETE_ALLOWED_ROLES.has(resolvedRole));

  // Documents Browser
  const [docTypeFilter, setDocTypeFilter] = useState<DocTypeFilter>("ALL");
  const [documents, setDocuments] = useState<MemoryDocumentDto[]>([]);
  const [docsLoading, setDocsLoading] = useState<boolean>(true);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [seeding, setSeeding] = useState<boolean>(false);

  // Action feedback
  const [feedback, setFeedback] = useState<{ tone: Tone; title?: string; message: string } | null>(
    null
  );

  // Upload / Ingest Form
  const [titleInput, setTitleInput] = useState<string>("");
  const [docTypeInput, setDocTypeInput] = useState<MemoryDocType>("PO");
  const [vendorIdInput, setVendorIdInput] = useState<string>("");
  const [amountUsdcInput, setAmountUsdcInput] = useState<string>("");
  const [refCodeInput, setRefCodeInput] = useState<string>("");
  const [contentInput, setContentInput] = useState<string>("");
  const [ingesting, setIngesting] = useState<boolean>(false);
  const [fileError, setFileError] = useState<string | null>(null);

  // Semantic Search Test (ENABLED for ALL roles including VIEWER / AUDITOR / AUDITOR_VIEWER)
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchDocType, setSearchDocType] = useState<DocTypeFilter>("ALL");
  const [searchLimit, setSearchLimit] = useState<string>("5");
  const [searching, setSearching] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchHits, setSearchHits] = useState<MemorySearchHitDto[] | null>(null);
  const [lastSearchedQuery, setLastSearchedQuery] = useState<string>("");

  const fetchDocuments = useCallback(async (filter: DocTypeFilter) => {
    setDocsLoading(true);
    setDocsError(null);
    const res = await listMemoryDocuments(filter === "ALL" ? undefined : filter);
    if (res.success && res.data && Array.isArray(res.data.documents)) {
      setDocuments(res.data.documents);
    } else {
      setDocuments([]);
      setDocsError(res.error || "Failed to load knowledge base documents.");
    }
    setDocsLoading(false);
  }, []);

  useEffect(() => {
    void fetchDocuments(docTypeFilter);
  }, [docTypeFilter, fetchDocuments]);

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileError(null);
    try {
      const text = await file.text();
      setContentInput(text);
      if (!titleInput.trim()) {
        setTitleInput(file.name.replace(/\.[^.]+$/, ""));
      }
    } catch (err: any) {
      setFileError(err?.message || "Failed to read selected file.");
    } finally {
      e.target.value = "";
    }
  };

  const handleIngestDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnlyRole || ingesting) return;
    if (!titleInput.trim() || !contentInput.trim()) return;

    setIngesting(true);
    setFeedback(null);

    const res = await createMemoryDocument({
      title: titleInput.trim(),
      docType: docTypeInput,
      content: contentInput.trim(),
      vendorId: vendorIdInput.trim() || undefined,
      amountUsdc: amountUsdcInput.trim() || undefined,
      refCode: refCodeInput.trim() || undefined,
    });
    setIngesting(false);

    if (res.success && res.data?.document) {
      const created = res.data.document;
      setFeedback({
        tone: "auto",
        title: "Document Indexed into Vector Memory",
        message: `"${created.title}" (${created.docType}) chunked into ${created.chunkCount} vector segment(s).`,
      });
      setTitleInput("");
      setVendorIdInput("");
      setAmountUsdcInput("");
      setRefCodeInput("");
      setContentInput("");
      await fetchDocuments(docTypeFilter);
    } else {
      setFeedback({
        tone: "danger",
        title: "Document Ingestion Failed",
        message: res.error || "Could not ingest document into vector memory.",
      });
    }
  };

  const handleSeedStarterDocs = async () => {
    if (isReadOnlyRole || seeding) return;
    setSeeding(true);
    setFeedback(null);

    const res = await seedMemoryDocuments();
    setSeeding(false);

    if (res.success && res.data) {
      setFeedback({
        tone: "auto",
        title: "Starter Knowledge Base Seeded",
        message: `Indexed ${res.data.seededCount} starter treasury document(s) (POs, receipts, contracts, policies).`,
      });
      await fetchDocuments(docTypeFilter);
    } else {
      setFeedback({
        tone: "danger",
        title: "Seed Operation Failed",
        message: res.error || "Failed to seed starter documents.",
      });
    }
  };

  const handleDeleteDocument = async (doc: MemoryDocumentDto) => {
    if (!canDeleteDocument || deletingDocId) return;
    const targetId = doc.documentId || doc.id;
    setDeletingDocId(targetId);
    setFeedback(null);

    const res = await deleteMemoryDocument(targetId);
    setDeletingDocId(null);

    if (res.success) {
      setFeedback({
        tone: "info",
        title: "Document Removed",
        message: `Deleted "${doc.title}" (${res.data?.deletedChunks ?? doc.chunkCount} chunk(s) purged).`,
      });
      setDocuments((prev) =>
        prev.filter((d) => d.documentId !== targetId && d.id !== targetId)
      );
    } else {
      setFeedback({
        tone: "danger",
        title: "Delete Failed",
        message: res.error || "Failed to delete document from vector memory.",
      });
    }
  };

  const handleSemanticSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q || searching) return;

    setSearching(true);
    setSearchError(null);
    const parsedLimit = Number(searchLimit);

    const res = await searchMemoryDocuments({
      query: q,
      limit: Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 5,
      docType: searchDocType === "ALL" ? undefined : searchDocType,
    });
    setSearching(false);

    if (res.success && res.data && Array.isArray(res.data.results)) {
      setSearchHits(res.data.results);
      setLastSearchedQuery(res.data.query || q);
    } else {
      setSearchHits([]);
      setSearchError(res.error || "Semantic search failed.");
    }
  };

  return (
    <div style={{ display: "grid", gap: 20 }}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ font: "600 var(--fs-4)/1.1 var(--font-figure)", margin: 0 }}>
            Treasury Knowledge Base & Vector Memory
          </h2>
          <p className="bz-muted" style={{ margin: "4px 0 0", maxWidth: "75ch" }}>
            Index purchase orders, goods receipts, vendor contracts, and treasury policies for 3-way invoice matching and RAG retrieval. Semantic search is available to all roles.
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Button
            variant="secondary"
            onClick={() => void fetchDocuments(docTypeFilter)}
            loading={docsLoading}
          >
            Refresh
          </Button>
          <Button
            variant="secondary"
            loading={seeding}
            disabled={isReadOnlyRole}
            onClick={() => void handleSeedStarterDocs()}
          >
            Seed Starter Docs
          </Button>
        </div>
      </header>

      {isReadOnlyRole ? (
        <Banner tone="gate" title={`Read-Only Role (${resolvedRole || "VIEWER"})`}>
          Document ingestion, seeding, and deletion are disabled for your role. Semantic search and document browsing remain enabled.
        </Banner>
      ) : !canDeleteDocument ? (
        <Banner tone="info" title={`Limited Delete Permission (${resolvedRole})`}>
          Deleting indexed documents requires OWNER, ADMIN, TREASURY_MANAGER, or MASTER_ADMIN role.
        </Banner>
      ) : null}

      {feedback && (
        <Banner tone={feedback.tone} title={feedback.title}>
          {feedback.message}
        </Banner>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))",
          gap: 16,
          alignItems: "start",
        }}
      >
        {/* Semantic Search Test Panel (Enabled for ALL roles) */}
        <Panel
          title="Semantic Search Test"
          actions={<Badge tone="auto">Open to All Roles</Badge>}
        >
          <div style={{ display: "grid", gap: 14 }}>
            <form onSubmit={handleSemanticSearch} style={{ display: "grid", gap: 12 }}>
              <Field label="Natural Language Query">
                {(id) => (
                  <TextInput
                    id={id}
                    value={searchQuery}
                    placeholder="e.g. AWS cloud compute invoice cap or net-30 payment terms"
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                )}
              </Field>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 120px auto",
                  gap: 8,
                  alignItems: "end",
                }}
              >
                <Field label="Document Type Filter">
                  {(id) => (
                    <Select<DocTypeFilter>
                      id={id}
                      value={searchDocType}
                      onChange={setSearchDocType}
                      options={DOC_TYPE_OPTIONS}
                    />
                  )}
                </Field>

                <Field label="Top K">
                  {(id) => (
                    <Select<string>
                      id={id}
                      value={searchLimit}
                      onChange={setSearchLimit}
                      options={[
                        { value: "3", label: "3 hits" },
                        { value: "5", label: "5 hits" },
                        { value: "10", label: "10 hits" },
                        { value: "20", label: "20 hits" },
                      ]}
                    />
                  )}
                </Field>

                <Button type="submit" loading={searching} disabled={!searchQuery.trim()}>
                  Search
                </Button>
              </div>
            </form>

            {searchError && (
              <Banner tone="danger" title="Search Error">
                {searchError}
              </Banner>
            )}

            {searching ? (
              <div style={{ display: "grid", gap: 10 }}>
                <Skeleton h={72} />
                <Skeleton h={72} />
              </div>
            ) : searchHits === null ? (
              <EmptyState title="Run a Semantic Query">
                Enter a phrase above to test vector similarity scoring across indexed treasury documents.
              </EmptyState>
            ) : searchHits.length === 0 ? (
              <EmptyState title="No Matching Chunks">
                No indexed chunks matched "{lastSearchedQuery}". Try broadening your query or seeding starter docs.
              </EmptyState>
            ) : (
              <div style={{ display: "grid", gap: 10 }}>
                <div className="bz-faint" style={{ fontSize: "0.8rem" }}>
                  Showing {searchHits.length} semantic match(es) for "{lastSearchedQuery}"
                </div>
                {searchHits.map((hit) => {
                  const pct = Math.max(0, Math.min(100, (hit.similarityScore || 0) * 100));
                  return (
                    <div
                      key={`${hit.id}-${hit.chunkIndex}`}
                      style={{
                        padding: 12,
                        borderRadius: "var(--r-ctl)",
                        backgroundColor: "var(--sunken)",
                        border: "1px solid var(--rule)",
                        display: "grid",
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          gap: 8,
                          alignItems: "center",
                          flexWrap: "wrap",
                        }}
                      >
                        <strong style={{ color: "var(--ink)" }}>{hit.title}</strong>
                        <Badge tone={DOC_TYPE_TONES[hit.docType] || "neutral"}>
                          {hit.docType}
                        </Badge>
                        <span className="bz-hash bz-faint" style={{ fontSize: "0.75rem" }}>
                          chunk #{hit.chunkIndex}
                        </span>
                        <span
                          className="bz-fig"
                          style={{
                            marginLeft: "auto",
                            fontWeight: 600,
                            color: pct >= 70 ? "var(--auto)" : pct >= 45 ? "var(--gate)" : "var(--ink-2)",
                          }}
                        >
                          {pct.toFixed(1)}% match
                        </span>
                      </div>

                      <Meter
                        value={pct}
                        tone={pct < 45 ? "danger" : pct < 70 ? "gate" : undefined}
                      />

                      <div
                        style={{
                          fontSize: "0.86rem",
                          color: "var(--ink)",
                          whiteSpace: "pre-wrap",
                          lineHeight: 1.45,
                        }}
                      >
                        {hit.content}
                      </div>

                      {hit.metadata && Object.keys(hit.metadata).length > 0 && (
                        <div className="bz-faint" style={{ fontSize: "0.76rem" }}>
                          Metadata: {JSON.stringify(hit.metadata)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Panel>

        {/* Upload / Ingest Document Form */}
        <Panel title="Ingest Knowledge Document">
          <form onSubmit={handleIngestDocument} style={{ display: "grid", gap: 12 }}>
            <div className="bz-grid">
              <Field label="Document Title">
                {(id) => (
                  <TextInput
                    id={id}
                    value={titleInput}
                    disabled={isReadOnlyRole || ingesting}
                    placeholder="e.g. PO-2026-0412 AWS Compute Reserve"
                    onChange={(e) => setTitleInput(e.target.value)}
                  />
                )}
              </Field>

              <Field label="Document Type">
                {(id) => (
                  <Select<MemoryDocType>
                    id={id}
                    value={docTypeInput}
                    disabled={isReadOnlyRole || ingesting}
                    onChange={setDocTypeInput}
                    options={[
                      { value: "PO", label: "Purchase Order (PO)" },
                      { value: "RECEIPT", label: "Goods Receipt (RECEIPT)" },
                      { value: "CONTRACT", label: "Contract (CONTRACT)" },
                      { value: "POLICY", label: "Policy (POLICY)" },
                      { value: "OTHER", label: "Other (OTHER)" },
                    ]}
                  />
                )}
              </Field>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                gap: 10,
              }}
            >
              <Field label="Vendor ID (Optional)">
                {(id) => (
                  <TextInput
                    id={id}
                    value={vendorIdInput}
                    disabled={isReadOnlyRole || ingesting}
                    placeholder="vendor_aws"
                    onChange={(e) => setVendorIdInput(e.target.value)}
                  />
                )}
              </Field>

              <Field label="Amount USDC (Optional)">
                {(id) => (
                  <TextInput
                    id={id}
                    value={amountUsdcInput}
                    disabled={isReadOnlyRole || ingesting}
                    placeholder="4500.000000"
                    onChange={(e) => setAmountUsdcInput(e.target.value)}
                  />
                )}
              </Field>

              <Field label="Ref Code (Optional)">
                {(id) => (
                  <TextInput
                    id={id}
                    value={refCodeInput}
                    disabled={isReadOnlyRole || ingesting}
                    placeholder="PO-2026-0412"
                    onChange={(e) => setRefCodeInput(e.target.value)}
                  />
                )}
              </Field>
            </div>

            <Field
              label="Load from File (.txt, .md, .json)"
              error={fileError || undefined}
              hint="Reads local text directly into the document content box below."
            >
              {(id, d) => (
                <input
                  id={id}
                  aria-describedby={d}
                  type="file"
                  accept=".txt,.md,.json,text/plain,text/markdown,application/json"
                  disabled={isReadOnlyRole || ingesting}
                  onChange={(e) => void handleFilePick(e)}
                  className="bz-input"
                />
              )}
            </Field>

            <Field label="Document Content">
              {(id) => (
                <textarea
                  id={id}
                  className="bz-input"
                  rows={6}
                  disabled={isReadOnlyRole || ingesting}
                  value={contentInput}
                  placeholder="Paste full PO terms, goods receipt details, vendor MSA, or internal treasury policy text..."
                  onChange={(e) => setContentInput(e.target.value)}
                />
              )}
            </Field>

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <Button
                type="submit"
                loading={ingesting}
                disabled={isReadOnlyRole || !titleInput.trim() || !contentInput.trim()}
              >
                Ingest & Vectorize Document
              </Button>
            </div>
          </form>
        </Panel>
      </div>

      {/* Document Browser */}
      <Panel
        title={`Indexed Document Browser (${documents.length})`}
        actions={
          <Tabs
            value={docTypeFilter}
            onChange={setDocTypeFilter}
            tabs={[
              { id: "ALL", label: "All" },
              { id: "PO", label: "PO" },
              { id: "RECEIPT", label: "Receipt" },
              { id: "CONTRACT", label: "Contract" },
              { id: "POLICY", label: "Policy" },
              { id: "OTHER", label: "Other" },
            ]}
          />
        }
      >
        {docsError && (
          <div style={{ marginBottom: 14 }}>
            <Banner tone="danger" title="Failed to Load Documents">
              {docsError}
            </Banner>
          </div>
        )}

        {docsLoading ? (
          <div style={{ display: "grid", gap: 12 }}>
            <Skeleton h={64} />
            <Skeleton h={64} />
            <Skeleton h={64} />
          </div>
        ) : documents.length === 0 ? (
          <EmptyState
            title="No Documents Indexed"
            action={
              <Button
                variant="secondary"
                disabled={isReadOnlyRole}
                loading={seeding}
                onClick={() => void handleSeedStarterDocs()}
              >
                Seed Starter Docs
              </Button>
            }
          >
            No documents match the current filter. Ingest a new document above or seed starter treasury records.
          </EmptyState>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {documents.map((doc) => {
              const targetId = doc.documentId || doc.id;
              return (
                <div
                  key={targetId}
                  style={{
                    padding: 14,
                    borderRadius: "var(--r-ctl)",
                    border: "1px solid var(--rule)",
                    backgroundColor: "var(--surface)",
                    display: "grid",
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      gap: 12,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ display: "grid", gap: 4 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <strong style={{ fontSize: "1rem", color: "var(--ink)" }}>
                          {doc.title}
                        </strong>
                        <Badge tone={DOC_TYPE_TONES[doc.docType] || "neutral"}>
                          {doc.docType}
                        </Badge>
                        <Badge tone="neutral" hollow>
                          {doc.chunkCount} chunk{doc.chunkCount === 1 ? "" : "s"}
                        </Badge>
                        {doc.collection && (
                          <span className="bz-hash bz-faint" style={{ fontSize: "0.76rem" }}>
                            {doc.collection}
                          </span>
                        )}
                      </div>

                      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                        <CopyChip value={targetId} label="document id" />
                        <span className="bz-faint" style={{ fontSize: "0.78rem" }}>
                          Indexed: {formatDateTime(doc.createdAt)}
                        </span>
                      </div>
                    </div>

                    <Button
                      variant="danger"
                      loading={deletingDocId === targetId}
                      disabled={!canDeleteDocument || Boolean(deletingDocId)}
                      title={
                        canDeleteDocument
                          ? "Delete document and all vector chunks"
                          : "Requires OWNER, ADMIN, TREASURY_MANAGER, or MASTER_ADMIN"
                      }
                      onClick={() => void handleDeleteDocument(doc)}
                    >
                      Delete
                    </Button>
                  </div>

                  {doc.metadata && Object.keys(doc.metadata).length > 0 && (
                    <div
                      style={{
                        display: "flex",
                        gap: 8,
                        flexWrap: "wrap",
                        fontSize: "0.78rem",
                      }}
                    >
                      {Object.entries(doc.metadata).map(([k, v]) => (
                        <span
                          key={k}
                          className="bz-hash"
                          style={{
                            padding: "2px 8px",
                            borderRadius: 4,
                            backgroundColor: "var(--sunken)",
                            border: "1px solid var(--rule)",
                            color: "var(--ink-2)",
                          }}
                        >
                          {k}: {typeof v === "object" ? JSON.stringify(v) : String(v)}
                        </span>
                      ))}
                    </div>
                  )}

                  {Array.isArray(doc.chunks) && doc.chunks.length > 0 && (
                    <details style={{ fontSize: "0.84rem", color: "var(--ink-2)" }}>
                      <summary style={{ cursor: "pointer", fontWeight: 600 }}>
                        View Indexed Chunks ({doc.chunks.length})
                      </summary>
                      <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
                        {doc.chunks.map((ch) => (
                          <div
                            key={ch.id || ch.chunkIndex}
                            style={{
                              padding: 10,
                              backgroundColor: "var(--sunken)",
                              border: "1px solid var(--rule)",
                              borderRadius: 4,
                            }}
                          >
                            <div className="bz-hash bz-faint" style={{ fontSize: "0.74rem", marginBottom: 4 }}>
                              Chunk #{ch.chunkIndex}
                            </div>
                            <div style={{ whiteSpace: "pre-wrap", color: "var(--ink)" }}>
                              {ch.content}
                            </div>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
}
