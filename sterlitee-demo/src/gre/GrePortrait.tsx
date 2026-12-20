import { useCallback, useEffect, useRef, useState } from 'react'

/** Portrait state kept by the parent so it survives step changes. */
export type PortraitValue = { data?: string; declined: boolean; notPermitted?: boolean }

export const EMPTY_PORTRAIT: PortraitValue = { declined: false }

type Props = {
  value: PortraitValue
  onChange: (v: PortraitValue) => void
  /** Admin toggle permissions.photos. */
  allowed: boolean
  /** Start the live camera only once a category is chosen (as in the original desk). */
  active?: boolean
}

type Phase = 'idle' | 'starting' | 'live' | 'captured' | 'declined'

const OUT_W = 720 // 4:5 portrait, fixed by design
const OUT_Q = 0.86

const CamIcon = () => (
  <svg viewBox="0 0 48 48" fill="none" stroke="var(--muted, currentColor)" strokeWidth="1.4" aria-hidden="true">
    <circle cx="24" cy="18" r="8" />
    <path d="M8 42c2-9 8.5-13 16-13s14 4 16 13" />
  </svg>
)

/** Centre-crops any source to 4:5 and returns a 720px JPEG data URL. */
function crop(src: CanvasImageSource, w: number, h: number): string | null {
  if (!w || !h) return null
  let cw = w
  let ch = (w * 5) / 4
  if (ch > h) {
    ch = h
    cw = (h * 4) / 5
  }
  const c = document.createElement('canvas')
  c.width = OUT_W
  c.height = Math.round((OUT_W * 5) / 4)
  const ctx = c.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(src, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', OUT_Q)
}

export function GrePortrait({ value, onChange, allowed, active = true }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const [live, setLive] = useState<Phase | null>(null) // transient camera phase
  const [note, setNote] = useState('')
  const [flash, setFlash] = useState(0)

  const phase: Phase = live ?? (value.data ? 'captured' : value.declined ? 'declined' : 'idle')

  const stopCam = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setLive(null)
  }, [])

  // Not permitted: report once so the server record says so, never open the camera.
  useEffect(() => {
    if (!allowed && !value.notPermitted) onChange({ declined: false, notPermitted: true })
    if (allowed && value.notPermitted) onChange({ declined: false })
  }, [allowed, value.notPermitted, onChange])

  const startCam = useCallback(async () => {
    if (streamRef.current) return
    if (!navigator.mediaDevices?.getUserMedia) {
      setNote('Live camera isn’t available here. Tap “Use device camera”.')
      return
    }
    setLive('starting')
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      })
      if (streamRef.current) {
        s.getTracks().forEach((t) => t.stop())
        return
      }
      streamRef.current = s
      setLive('live')
    } catch {
      setLive(null)
      setNote('Live camera isn’t available here. Tap “Use device camera”.')
    }
  }, [])

  // Attach the stream once the <video> exists.
  useEffect(() => {
    const v = videoRef.current
    if (live === 'live' && v && streamRef.current) {
      v.srcObject = streamRef.current
      void v.play().catch(() => undefined)
    }
  }, [live])

  // Auto-start like the original once a category exists and nothing is captured yet.
  useEffect(() => {
    if (allowed && active && !value.data && !value.declined && phase === 'idle') void startCam()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, active])

  // The camera must never outlive this component.
  useEffect(() => stopCam, [stopCam])

  const take = (src: CanvasImageSource, w: number, h: number) => {
    const data = crop(src, w, h)
    if (!data) {
      setNote('Couldn’t read the image. Please try again.')
      return
    }
    stopCam()
    setFlash((n) => n + 1)
    onChange({ data, declined: false })
  }

  const capture = () => {
    const v = videoRef.current
    if (v) take(v, v.videoWidth, v.videoHeight)
  }

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    const input = e.target
    if (!file) return
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      take(img, img.naturalWidth, img.naturalHeight)
      URL.revokeObjectURL(url)
      input.value = ''
    }
    img.onerror = () => {
      setNote('Couldn’t read that photo. Please try again.')
      URL.revokeObjectURL(url)
      input.value = ''
    }
    img.src = url
  }

  const retake = () => {
    setNote('')
    onChange({ declined: false })
    void startCam()
  }

  const decline = () => {
    stopCam()
    onChange({ declined: true })
  }

  if (!allowed) {
    return (
      <div className="gd-photo-wrap" data-testid="portrait-off">
        <div className="gd-frame" data-state="declined">
          <div className="gd-ph">
            <CamIcon />
            <div>Photos are off for this desk</div>
          </div>
        </div>
        <div className="gd-photo-actions">
          <p className="gd-hint">No portrait is needed. Please continue.</p>
        </div>
      </div>
    )
  }

  const hint =
    note ||
    (phase === 'live'
      ? 'Centre the face within the oval and capture.'
      : phase === 'captured'
        ? 'Looks good. Retake if needed, or continue.'
        : phase === 'declined'
          ? 'Noted in the register as “Declined by visitor”.'
          : 'Tap “Start camera”, or use the tablet’s own camera.')
  const done = phase === 'captured' || phase === 'declined'

  return (
    <div className="gd-photo-wrap">
      <div className="gd-frame" data-state={phase}>
        <video ref={videoRef} playsInline muted autoPlay hidden={phase !== 'live'} />
        {phase === 'captured' && value.data && <img src={value.data} alt="Captured portrait" />}
        <div className="gd-oval" />
        {phase !== 'live' && phase !== 'captured' && (
          <div className="gd-ph">
            <CamIcon />
            {phase === 'declined' ? (
              <div>
                <b>No photo</b>
                <br />
                Visitor preferred not to be photographed.
              </div>
            ) : (
              <div>{phase === 'starting' ? 'Starting camera…' : 'Portrait appears here'}</div>
            )}
          </div>
        )}
        <div key={flash} className={`gd-flash${flash ? ' gd-go' : ''}`} />
        <i className="gd-c gd-tl" />
        <i className="gd-c gd-tr" />
        <i className="gd-c gd-bl" />
        <i className="gd-c gd-br" />
      </div>
      <div className="gd-photo-actions">
        {phase === 'live' && (
          <button className="gd-btn gd-gold" type="button" onClick={capture}>
            <span className="gd-dot" />
            Capture portrait
          </button>
        )}
        {phase === 'idle' && (
          <button className="gd-btn gd-navy" type="button" onClick={() => void startCam()}>
            Start camera
          </button>
        )}
        {done && (
          <button className="gd-btn gd-ghost" type="button" onClick={retake}>
            {phase === 'declined' ? 'Take a photo instead' : 'Retake'}
          </button>
        )}
        {!done && (
          <>
            <button
              className="gd-btn gd-ghost"
              type="button"
              onClick={() => {
                stopCam()
                fileRef.current?.click()
              }}
            >
              Use device camera
            </button>
            <button className="gd-btn gd-link" type="button" onClick={decline}>
              Visitor prefers no photo
            </button>
          </>
        )}
        <p className="gd-hint">{hint}</p>
        <input ref={fileRef} type="file" accept="image/*" capture="user" hidden onChange={onFile} />
      </div>
    </div>
  )
}
