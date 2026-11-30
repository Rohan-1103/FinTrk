import { useEffect, useRef } from 'react'

export default function AudioWaveform({ analyser }: { analyser: AnalyserNode | null }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!analyser) return
    const context = canvas.current?.getContext('2d')
    if (!context) return
    const samples = new Uint8Array(analyser.fftSize)
    let frame = 0
    function draw() {
      analyser!.getByteTimeDomainData(samples)
      context!.clearRect(0, 0, 600, 120)
      context!.strokeStyle = '#164E3D'
      context!.lineWidth = 2
      context!.beginPath()
      samples.forEach((value, index) => {
        const x = (index / (samples.length - 1)) * 600
        const y = (value / 255) * 120
        if (index === 0) context!.moveTo(x, y)
        else context!.lineTo(x, y)
      })
      context!.stroke()
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [analyser])

  return <canvas ref={canvas} width={600} height={120} role="img" aria-label={analyser ? 'Live microphone waveform' : 'Microphone waveform inactive'} className="my-4 h-24 w-full rounded-control border border-line bg-secondary/50" />
}
