import { useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  CheckCircle2,
  FileText,
  Image as ImageIcon,
  Lock,
  Printer,
  QrCode,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';

const WORKFLOW_STEPS = [
  {
    num: '01',
    title: 'SCAN',
    accent: 'bg-[#FFD84D] text-[#171717]',
    desc: 'Every shop gets a unique QR poster. Customers point their phone camera — zero app install, zero login.',
  },
  {
    num: '02',
    title: 'UPLOAD',
    accent: 'bg-[#FFF5E6] text-[#171717]',
    desc: 'Multi-file drag & drop for photos, PDFs, Office docs, and ZIPs. Validated by magic bytes, encrypted immediately.',
  },
  {
    num: '03',
    title: 'STUDIO',
    accent: 'bg-[#A9E5C4] text-[#171717]',
    desc: 'Crop photos, build passport grids, select PDF pages, mix colour & B&W per file, then trigger 1-click printing.',
  },
  {
    num: '04',
    title: 'GONE',
    accent: 'bg-[#FF5A1F] text-[#FFF5E6]',
    desc: 'Once printed or expired, encrypted temp files are overwritten and purged automatically. Nothing lingers on your PC.',
  },
];

export default function LandingPage() {
  const [simStep, setSimStep] = useState<'queued' | 'printing' | 'purged'>('queued');

  return (
    <div className="min-h-screen bg-[#FFF5E6] text-[#171717]">
      {/* Editorial Top Ribbon */}
      <div className="border-b-2 border-[#171717] bg-[#171717] text-[#FFF5E6] px-4 py-2 text-xs font-mono-code tracking-wider flex flex-wrap items-center justify-between gap-2">
        <span>PRINTQ STUDIO PLATFORM // PRIVACY-FIRST PRINT WORKFLOW</span>
        <span className="text-[#FFD84D]">SCAN. UPLOAD. PRINT. GONE.</span>
      </div>

      {/* Main Navigation */}
      <header className="border-b-2 border-[#171717] bg-[#FFF5E6] sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-3 group">
            <div className="w-10 h-10 bg-[#FF5A1F] ink-border flex items-center justify-center font-display font-bold text-xl text-[#FFF5E6] group-hover:bg-[#2457FF] transition-colors">
              Q
            </div>
            <div>
              <span className="font-display font-bold text-2xl tracking-tight leading-none block">
                PRINTQ
              </span>
              <span className="text-[10px] font-mono-code uppercase tracking-widest text-[#171717]/70">
                Ephemeral Print OS
              </span>
            </div>
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            <a href="#workflow" className="hover:text-[#FF5A1F] transition-colors">
              Workflow
            </a>
            <a href="#privacy" className="hover:text-[#FF5A1F] transition-colors">
              Privacy Engine
            </a>
            <a href="#formats" className="hover:text-[#FF5A1F] transition-colors">
              Studio Tools
            </a>
          </nav>

          <div className="flex items-center gap-3">
            <Link
              to="/login"
              className="px-4 py-2 text-sm font-bold border-2 border-[#171717] bg-[#FFF5E6] hover:bg-[#FFD84D] transition-colors"
            >
              Owner Login
            </Link>
            <Link
              to="/register"
              className="ink-btn px-4 py-2 text-sm font-bold bg-[#FF5A1F] text-[#FFF5E6] flex items-center gap-2"
            >
              Launch Shop <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </header>

      {/* Hero Editorial Grid */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-10 lg:py-16">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
            className="lg:col-span-7 flex flex-col justify-between bg-[#FFF5E6] ink-border ink-shadow-lg p-6 sm:p-10"
          >
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 bg-[#FFD84D] ink-border text-xs font-mono-code font-bold uppercase mb-6">
                <Lock className="w-3.5 h-3.5" /> Zero WhatsApp • Zero USB Sticks • Zero Permanent Storage
              </div>
              <h1 className="font-display font-bold text-4xl sm:text-6xl leading-[0.98] tracking-tight mb-6">
                Print shops deserve{' '}
                <span className="font-editorial italic font-normal text-[#FF5A1F]">
                  clean counters
                </span>{' '}
                and private customer files.
              </h1>
              <p className="text-base sm:text-lg text-[#171717]/80 max-w-2xl leading-relaxed mb-8">
                Give walk-in customers a single QR code to upload photos, PDFs, and documents
                straight from their phone. Preview, crop passport grids, mix print settings per
                file, print the entire order in one click — and watch every file vanish
                automatically.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-4 border-t-2 border-[#171717]">
              <Link
                to="/register"
                className="ink-btn bg-[#FF5A1F] text-[#FFF5E6] px-6 py-3.5 font-display font-bold text-base flex items-center gap-2"
              >
                Create Your Shop QR <ArrowRight className="w-4 h-4" />
              </Link>
              <Link
                to="/dashboard"
                className="ink-btn bg-[#FFD84D] text-[#171717] px-6 py-3.5 font-display font-bold text-base"
              >
                Open Owner Studio
              </Link>
            </div>
          </motion.div>

          {/* Interactive Live Specimen Card */}
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.08 }}
            className="lg:col-span-5 bg-[#171717] text-[#FFF5E6] ink-border ink-shadow-lg p-6 sm:p-8 flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between border-b border-[#FFF5E6]/20 pb-4 mb-5">
                <div>
                  <span className="text-[11px] font-mono-code text-[#A9E5C4] uppercase tracking-wider block">
                    Live Ephemeral Job Ticket
                  </span>
                  <span className="font-mono-code text-2xl font-bold text-[#FFD84D]">
                    PQ-84K2M
                  </span>
                </div>
                <div className="px-3 py-1 bg-[#2457FF] text-[#FFF5E6] font-mono-code text-xs font-bold uppercase">
                  AES-256-GCM
                </div>
              </div>

              <div className="space-y-3 mb-6">
                <div className="flex items-center justify-between p-3 bg-[#FFF5E6]/5 border border-[#FFF5E6]/20">
                  <div className="flex items-center gap-3">
                    <ImageIcon className="w-5 h-5 text-[#FF5A1F]" />
                    <div>
                      <p className="text-sm font-bold">visa_portrait.jpg</p>
                      <p className="text-xs font-mono-code text-[#FFF5E6]/60">
                        Passport Grid • A4 • Colour • 1 copy
                      </p>
                    </div>
                  </div>
                  <span className="text-xs font-mono-code text-[#A9E5C4]">
                    {simStep === 'purged' ? 'WIPED' : 'ENCRYPTED'}
                  </span>
                </div>

                <div className="flex items-center justify-between p-3 bg-[#FFF5E6]/5 border border-[#FFF5E6]/20">
                  <div className="flex items-center gap-3">
                    <FileText className="w-5 h-5 text-[#FFD84D]" />
                    <div>
                      <p className="text-sm font-bold">lease_agreement.pdf</p>
                      <p className="text-xs font-mono-code text-[#FFF5E6]/60">
                        Pages 1-4 • B&W • Duplex • 2 copies
                      </p>
                    </div>
                  </div>
                  <span className="text-xs font-mono-code text-[#A9E5C4]">
                    {simStep === 'purged' ? 'WIPED' : 'ENCRYPTED'}
                  </span>
                </div>
              </div>
            </div>

            <div className="bg-[#FFF5E6] text-[#171717] p-4 border-2 border-[#FF5A1F]">
              <p className="text-xs font-mono-code uppercase font-bold mb-3">
                Test Ephemeral Lifecycle:
              </p>
              <div className="grid grid-cols-3 gap-2 mb-3">
                <button
                  onClick={() => setSimStep('queued')}
                  className={`py-2 px-2 text-xs font-bold border-2 border-[#171717] cursor-pointer ${
                    simStep === 'queued' ? 'bg-[#FFD84D]' : 'bg-white'
                  }`}
                >
                  1. Uploaded
                </button>
                <button
                  onClick={() => setSimStep('printing')}
                  className={`py-2 px-2 text-xs font-bold border-2 border-[#171717] cursor-pointer ${
                    simStep === 'printing' ? 'bg-[#2457FF] text-white' : 'bg-white'
                  }`}
                >
                  2. Print All
                </button>
                <button
                  onClick={() => setSimStep('purged')}
                  className={`py-2 px-2 text-xs font-bold border-2 border-[#171717] cursor-pointer ${
                    simStep === 'purged' ? 'bg-[#A9E5C4]' : 'bg-white'
                  }`}
                >
                  3. Gone
                </button>
              </div>
              <p className="text-xs font-medium">
                {simStep === 'queued' &&
                  'Customer scanned QR & uploaded 2 files. Vault TTL countdown active (30m).'}
                {simStep === 'printing' &&
                  'Unified print-ready PDF streamed with per-file crop, passport grid & B&W settings.'}
                {simStep === 'purged' &&
                  'Temp blobs overwritten & unlinked from disk. Only operational job reference remains.'}
              </p>
            </div>
          </motion.div>
        </div>
      </section>

      {/* Cobalt Blue + Yellow Editorial Workflow Band */}
      <section id="workflow" className="border-y-2 border-[#171717] bg-[#2457FF] text-[#FFF5E6] py-14">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-10">
            <div>
              <span className="font-mono-code text-xs uppercase tracking-widest text-[#FFD84D] block mb-2">
                // FOUR-STEP COUNTER FLOW
              </span>
              <h2 className="font-display font-bold text-3xl sm:text-5xl tracking-tight">
                Scan. Upload. Print. Gone.
              </h2>
            </div>
            <p className="text-sm sm:text-base text-[#FFF5E6]/85 max-w-md">
              Built for real print counters handling rush-hour queues — not slow cloud drives.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {WORKFLOW_STEPS.map((step) => (
              <div
                key={step.num}
                className="bg-[#FFF5E6] text-[#171717] ink-border ink-shadow p-6 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <span className="font-mono-code text-xs font-bold">{step.num}</span>
                    <span className={`px-2.5 py-0.5 ink-border text-xs font-display font-bold ${step.accent}`}>
                      {step.title}
                    </span>
                  </div>
                  <p className="text-sm leading-relaxed text-[#171717]/85">{step.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Privacy Manifesto Band */}
      <section id="privacy" className="bg-[#171717] text-[#FFF5E6] py-16 border-b-2 border-[#171717]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          <div className="lg:col-span-5">
            <span className="inline-block px-3 py-1 bg-[#A9E5C4] text-[#171717] font-mono-code text-xs font-bold uppercase mb-4">
              Privacy-First Architecture
            </span>
            <h2 className="font-display font-bold text-3xl sm:text-5xl leading-tight mb-5">
              Your shop is a{' '}
              <span className="font-editorial italic font-normal text-[#FF5A1F]">
                printer
              </span>
              , not a photo archive.
            </h2>
            <p className="text-[#FFF5E6]/80 text-base leading-relaxed mb-6">
              Customers hand over IDs, bank statements, family portraits, and legal contracts.
              PrintQ isolates every shop tenant, encrypts uploads on arrival, never exposes public
              URLs, and wipes files automatically.
            </p>
            <div className="p-4 border border-[#FFD84D]/50 bg-[#FFD84D]/10 text-xs text-[#FFD84D] leading-relaxed flex gap-3">
              <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
              <span>
                <strong>Honest Security Disclosure:</strong> PrintQ deletes all encrypted temporary
                files from application storage after printing or expiry. However, your OS print
                spooler, printer hardware memory, or browser print preview may temporarily buffer
                pages outside web app control.
              </span>
            </div>
          </div>

          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
            {[
              {
                icon: Lock,
                title: 'AES-256-GCM Ephemeral Vault',
                body: 'Every uploaded byte is encrypted with a per-file random IV before touching temporary storage. No plaintext customer files sit on disk.',
              },
              {
                icon: Trash2,
                title: 'Auto-Purge + Expiration Sweeper',
                body: 'Files wipe immediately upon completion AND via a 30-second background sweeper even if the owner closes the browser.',
              },
              {
                icon: QrCode,
                title: 'Magic-Byte & Zip-Bomb Defense',
                body: 'Executable binaries, scripts, HTML/SVG payloads, Zip-Slip paths, and compressed bombs are rejected before entering storage.',
              },
              {
                icon: Printer,
                title: 'Browser Print + Local Print Agent',
                body: 'Print immediately via Browser Print (Mode A) or pair our authenticated Local Print Agent (Mode B) for silent OS printer dispatch.',
              },
            ].map((item) => (
              <div key={item.title} className="p-6 border-2 border-[#FFF5E6]/25 bg-[#FFF5E6]/5">
                <item.icon className="w-6 h-6 text-[#FF5A1F] mb-3" />
                <h3 className="font-display font-bold text-lg mb-2">{item.title}</h3>
                <p className="text-sm text-[#FFF5E6]/75 leading-relaxed">{item.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Studio Tools & Formats */}
      <section id="formats" className="max-w-7xl mx-auto px-4 sm:px-6 py-16">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="bg-[#FFD84D] ink-border ink-shadow p-8">
            <span className="font-mono-code text-xs font-bold uppercase block mb-2">
              01 // SUPPORTED INPUTS
            </span>
            <h3 className="font-display font-bold text-3xl mb-4">
              Photos, PDFs, Office & Safe ZIPs
            </h3>
            <div className="flex flex-wrap gap-2 mb-5">
              {['JPG', 'PNG', 'WEBP', 'HEIC', 'PDF', 'DOCX', 'XLSX', 'PPTX', 'CSV', 'TXT', 'ZIP'].map(
                (fmt) => (
                  <span
                    key={fmt}
                    className="px-3 py-1 bg-[#FFF5E6] ink-border font-mono-code text-xs font-bold"
                  >
                    {fmt}
                  </span>
                )
              )}
            </div>
            <p className="text-sm text-[#171717]/85">
              Every file inside a single order can use completely different paper sizes, colour
              modes, page ranges, and photo layouts.
            </p>
          </div>

          <div className="bg-[#A9E5C4] ink-border ink-shadow p-8">
            <span className="font-mono-code text-xs font-bold uppercase block mb-2">
              02 // IN-BROWSER STUDIO
            </span>
            <h3 className="font-display font-bold text-3xl mb-4">
              Edit, Crop & Batch-Print Instantly
            </h3>
            <ul className="space-y-2.5 text-sm font-medium">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" /> Interactive photo crop, rotate,
                brightness, contrast & passport-grid builder
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" /> PDF thumbnail strip with visual
                page-by-page range selection
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" /> One-click unified print bundle for an
                entire multi-file customer order
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" /> Downloadable high-contrast A4 QR
                poster for your shop counter
              </li>
            </ul>
          </div>
        </div>
      </section>

      {/* Footer CTA */}
      <footer className="border-t-2 border-[#171717] bg-[#FF5A1F] text-[#FFF5E6] py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div>
            <p className="font-mono-code text-xs uppercase tracking-widest mb-2">
              PRINTQ — YOUR FILES. YOUR PRIVACY. YOUR PRINTS.
            </p>
            <h2 className="font-display font-bold text-3xl sm:text-4xl">
              Ready to clean up your print counter?
            </h2>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link
              to="/register"
              className="ink-btn bg-[#FFF5E6] text-[#171717] px-6 py-3.5 font-display font-bold flex items-center gap-2"
            >
              <Sparkles className="w-4 h-4" /> Register Printing Shop
            </Link>
            <Link
              to="/login"
              className="ink-btn bg-[#171717] text-[#FFF5E6] px-6 py-3.5 font-display font-bold flex items-center gap-2"
            >
              <Upload className="w-4 h-4" /> Owner Sign In
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
