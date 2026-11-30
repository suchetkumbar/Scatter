import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { CloudRenderer } from './CloudRenderer.js'

/**
 * React wrapper around CloudRenderer. A new `points` object loads a dataset (with
 * the assembly animation); a new `layout` for the same points morphs to it.
 */
const ParticleCloud = forwardRef(function ParticleCloud(
  {
    points,
    colors,
    layout,
    overlay,
    visibility,
    focus,
    insets,
    pointScale = 1,
    repel = true,
    reducedMotion = false,
    intro = true,
    glow = true,
    quality = 'auto',
    vignette = true,
    tool = 'pan',
    lensLocked = false,
    lift = false,
    heightLabel = null,
    pinCard,
    onHover,
    onPin,
    onSelect,
    className,
  },
  ref,
) {
  const host = useRef(null)
  const r = useRef(null)
  const loaded = useRef(null)
  const hoverCb = useRef(onHover)
  hoverCb.current = onHover
  const pinCb = useRef(onPin)
  pinCb.current = onPin
  const selectCb = useRef(onSelect)
  selectCb.current = onSelect

  useEffect(() => {
    const renderer = new CloudRenderer(host.current, {
      onHover: (h) => hoverCb.current?.(h),
      onPin: (i) => pinCb.current?.(i),
      onSelect: (sel, count) => selectCb.current?.(sel, count),
      quality,
      vignette,
    })
    r.current = renderer
    return () => {
      renderer.dispose()
      r.current = null
      loaded.current = null
    }
  }, [])

  // Settings that the next data load depends on go first.
  useEffect(() => r.current?.setReducedMotion(reducedMotion), [reducedMotion])
  useEffect(() => {
    if (insets) r.current?.setInsets(insets)
  }, [insets])

  useEffect(() => {
    const R = r.current
    if (!R || !points || !layout || !colors) return
    if (loaded.current !== points) {
      R.setData(points, colors, layout, { intro })
      R.setOverlay(overlay)
      loaded.current = points
    } else {
      R.setLayout(layout, overlay)
    }
    // overlay/colors/intro are applied by their own effects when they change alone
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, layout])

  useEffect(() => {
    if (colors && loaded.current === points) r.current?.setColors(colors)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colors])
  useEffect(() => {
    if (loaded.current === points) r.current?.setOverlay(overlay)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlay])
  useEffect(() => {
    if (visibility && loaded.current === points) r.current?.setVisibility(visibility)
  }, [visibility, points])
  useEffect(() => r.current?.setFocus(focus?.slot ?? null, focus?.dim), [focus?.slot, focus?.dim])
  useEffect(() => r.current?.setPointScale(pointScale), [pointScale])
  useEffect(() => r.current?.setRepel(repel), [repel])
  useEffect(() => r.current?.setGlow(glow), [glow])
  useEffect(() => r.current?.setTool(tool), [tool])
  useEffect(() => r.current?.setLensLocked(lensLocked), [lensLocked])
  useEffect(() => r.current?.setHeightLabel(heightLabel), [heightLabel])
  useEffect(() => {
    if (loaded.current === points) r.current?.setLift(lift)
  }, [lift, points])
  useEffect(() => r.current?.setPinCard(pinCard?.current ?? null), [pinCard])
  useEffect(() => {
    if (insets && loaded.current) r.current?.resetView()
  }, [insets])

  useImperativeHandle(ref, () => ({
    zoomIn: () => r.current?.zoomBy(1 / 1.6),
    zoomOut: () => r.current?.zoomBy(1.6),
    reset: () => r.current?.resetView(),
    fitVisible: () => r.current?.fitVisible(),
    unpin: () => r.current?.unpin(),
    clearSelection: () => r.current?.clearSelection(),
    fitSelection: () => r.current?.fitSelection(),
    replay: {
      start: (order, onProgress) => r.current?.startReplay(order, onProgress),
      play: () => r.current?.playReplay(),
      pause: () => r.current?.pauseReplay(),
      seek: (p) => r.current?.seekReplay(p),
      stop: () => r.current?.stopReplay(),
    },
  }))

  return <div ref={host} className={className} />
})

export default ParticleCloud
