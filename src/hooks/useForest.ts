import { useCallback, useEffect, useState } from 'react'
import type {
  CreateNodeRequest,
  CreateNodeResponse,
  CreateNoteRequest,
  CreateNoteResponse,
  CreateTaskRequest,
  CreateSessionResponse,
  CreateTaskResponse,
  DeleteNodeResponse,
  ForestState,
  ImportSessionRequest,
  ImportSessionResponse,
  ReferenceFile,
  SessionUpdateResponse,
  UpdateNodeResponse,
} from '../../shared/types'
import { reconcileForestState } from '../lib/state-sync'

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting'

export function newer(previous: ForestState | null, next: ForestState): ForestState {
  if (previous && previous.revision > next.revision) return previous
  // Snapshots are parsed fresh on every SSE/POST update. Reconcile them so
  // unchanged nodes/sessions keep object and array identity for memoized views.
  return reconcileForestState(previous, next)
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string }
    return body.error ?? `Request failed with HTTP ${response.status}.`
  } catch {
    return `Request failed with HTTP ${response.status}.`
  }
}

/**
 * One SSE connection keeps the tree in sync while a DSH session runs.
 * The POST responses also carry a snapshot, so a new node appears even before
 * the next stream frame arrives.
 */
export function useForest() {
  const [state, setState] = useState<ForestState | null>(null)
  const [connection, setConnection] = useState<ConnectionStatus>('connecting')
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const controller = new AbortController()

    fetch('/api/state', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(await readError(response))
        return (await response.json()) as ForestState
      })
      .then((next) => {
        if (!active) return
        setState((previous) => newer(previous, next))
        setLoadError(null)
        setConnection('connected')
      })
      .catch((error) => {
        if (!active || controller.signal.aborted) return
        setLoadError(error instanceof Error ? error.message : String(error))
      })

    const source = new EventSource('/api/events')
    source.onopen = () => {
      if (active) setConnection('connected')
    }
    source.onerror = () => {
      if (active) setConnection('reconnecting')
    }
    const onState = (event: MessageEvent<string>) => {
      if (!active) return
      try {
        const next = JSON.parse(event.data) as ForestState
        setState((previous) => newer(previous, next))
        setLoadError(null)
        setConnection('connected')
      } catch (error) {
        console.error('[magichand] invalid state event', error)
      }
    }
    source.addEventListener('state', onState as EventListener)
    return () => {
      active = false
      controller.abort()
      source.removeEventListener('state', onState as EventListener)
      source.close()
    }
  }, [])

  const importSession = useCallback(
    async (request: ImportSessionRequest): Promise<ImportSessionResponse> => {
      const response = await fetch('/api/sessions/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      })
      if (!response.ok) throw new Error(await readError(response))
      const body = (await response.json()) as ImportSessionResponse
      setState((previous) => newer(previous, body.state))
      return body
    },
    [],
  )

  const createSession = useCallback(async (title?: string): Promise<CreateSessionResponse> => {
    const response = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(title ? { title } : {}),
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as CreateSessionResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const uploadReference = useCallback(async (file: File): Promise<ReferenceFile> => {
    const params = new URLSearchParams({
      name: file.name || 'reference',
      type: file.type || 'application/octet-stream',
    })
    const response = await fetch(`/api/references?${params.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    })
    if (!response.ok) throw new Error(await readError(response))
    return (await response.json()) as ReferenceFile
  }, [])

  const createTask = useCallback(async (request: CreateTaskRequest): Promise<CreateTaskResponse> => {
    const response = await fetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as CreateTaskResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const createNote = useCallback(async (request: CreateNoteRequest): Promise<CreateNoteResponse> => {
    const response = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as CreateNoteResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const createNode = useCallback(async (request: CreateNodeRequest): Promise<CreateNodeResponse> => {
    const response = await fetch('/api/nodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as CreateNodeResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const updateNodeContent = useCallback(
    async (id: string, content: string, reevaluate = false): Promise<UpdateNodeResponse> => {
      const response = await fetch(`/api/nodes/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, reevaluate }),
      })
      if (!response.ok) throw new Error(await readError(response))
      const body = (await response.json()) as UpdateNodeResponse
      setState((previous) => newer(previous, body.state))
      return body
    },
    [],
  )

  const deleteNode = useCallback(async (id: string): Promise<DeleteNodeResponse> => {
    const response = await fetch(`/api/nodes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as DeleteNodeResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const markNodeRead = useCallback(async (id: string): Promise<UpdateNodeResponse> => {
    const response = await fetch(`/api/nodes/${encodeURIComponent(id)}/read`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as UpdateNodeResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const retryNode = useCallback(async (id: string): Promise<UpdateNodeResponse> => {
    const response = await fetch(`/api/nodes/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as UpdateNodeResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const stopNode = useCallback(async (id: string): Promise<UpdateNodeResponse> => {
    const response = await fetch(`/api/nodes/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as UpdateNodeResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const resumeNode = useCallback(async (id: string): Promise<UpdateNodeResponse> => {
    const response = await fetch(`/api/nodes/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as UpdateNodeResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const askNode = useCallback(async (id: string): Promise<CreateNodeResponse> => {
    const response = await fetch(`/api/nodes/${encodeURIComponent(id)}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as CreateNodeResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const renameSession = useCallback(async (id: string, title: string): Promise<SessionUpdateResponse> => {
    const response = await fetch(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as SessionUpdateResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const archiveSession = useCallback(async (id: string): Promise<SessionUpdateResponse> => {
    const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/archive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as SessionUpdateResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const restoreSession = useCallback(async (id: string): Promise<SessionUpdateResponse> => {
    const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })
    if (!response.ok) throw new Error(await readError(response))
    const body = (await response.json()) as SessionUpdateResponse
    setState((previous) => newer(previous, body.state))
    return body
  }, [])

  const decideApproval = useCallback(
    async (id: string, decision: 'allowed-once' | 'always' | 'rejected' | 'cancelled') => {
      const response = await fetch(`/api/approvals/${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      })
      if (!response.ok) throw new Error(await readError(response))
    },
    [],
  )

  return {
    state,
    connection,
    loadError,
    importSession,
    createSession,
    uploadReference,
    createTask,
    createNote,
    createNode,
    updateNodeContent,
    markNodeRead,
    deleteNode,
    retryNode,
    stopNode,
    resumeNode,
    askNode,
    renameSession,
    archiveSession,
    restoreSession,
    decideApproval,
  }
}
