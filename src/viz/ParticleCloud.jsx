import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { CloudRenderer } from './CloudRenderer.js'

/** React wrapper around CloudRenderer. Props update the renderer without rebuilding it. */
const ParticleCloud = forwardRef(function ParticleCloud(
  { points, colors, filter, pointScale = 1, repel = true, onHover, className },
  ref,
) {
  const host = useRef(null)
  const r = useRef(null)
  const hoverCb = useRef(onHover)
  hoverCb.current = onHover

  useEffect(() => {
    const renderer = new CloudRenderer(host.current, { onHover: (h) => hoverCb.current?.(h) })
    r.current = renderer
    return () => {
      renderer.dispose()
      r.current = null
    }
  }, [])

  useEffect(() => {
    if (points && colors) r.current?.setPoints(points, colors)
    // Colours are applied by the next effect when only they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points])

  useEffect(() => {
    if (colors) r.current?.setColors(colors)
  }, [colors])

  useEffect(() => {
    if (filter) r.current?.setFilter(filter)
  }, [filter, points])

  useEffect(() => r.current?.setPointScale(pointScale), [pointScale])
  useEffect(() => r.current?.setRepel(repel), [repel])

  useImperativeHandle(ref, () => ({
    zoomIn: () => r.current?.zoomBy(1 / 1.5),
    zoomOut: () => r.current?.zoomBy(1.5),
    reset: () => r.current?.resetView(),
  }))

  return <div ref={host} className={className} />
})

export default ParticleCloud
