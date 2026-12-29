// Development only. The reviewer chooses each role independently of the
// skeleton. CSS flags request evidence; they never select or resize a node.
function capture({origin, layout, interaction = null, visual, paints, neighbors = [],
                  requireOutline = false, hitPoints = []}) {
  const base = origin.getBoundingClientRect()
  const rect = el => {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) throw Error('Empty bounds')
    return [r.x - base.x, r.y - base.y, r.width, r.height]
  }
  const box = rect(visual)
  const [x, y, w, h] = box
  const css = getComputedStyle(visual)
  if (css.visibility !== 'visible' || Number(css.opacity) === 0) throw Error('Invisible target')
  const radii = ['TopLeft','TopRight','BottomRight','BottomLeft'].map(corner => {
    const [a,b=a] = css['border'+corner+'Radius'].split(/\s+/)
    const length = (v,size) => {
      if (v.endsWith('%')) return size * parseFloat(v) / 100
      if (v.endsWith('px')) return parseFloat(v)
      throw Error('Resolve complex radius before comparing')
    }
    const rx = length(a,w), ry = length(b,h)
    return rx && ry ? [rx,ry] : [0,0]
  })
  // CSS scales all radii together when adjacent corners would overlap.
  const [tl,tr,br,bl] = radii
  const scale = Math.min(1,w/(tl[0]+tr[0]),w/(bl[0]+br[0]),h/(tl[1]+bl[1]),h/(tr[1]+br[1]))
  const outer = rect(layout)
  const [l,t,width,height] = outer
  if (!paints.includes(visual) || new Set(paints).size !== paints.length)
    throw Error('List each visible layer once, including the target')
  const review = new Set()
  if (requireOutline) review.add('reviewer')
  if (css.backgroundColor === 'rgba(0, 0, 0, 0)') review.add('transparent target')
  if (visual===layout && interaction && visual!==interaction)
    review.add('layout used as paint around a separate hit region')
  for (let el=visual; el; el=el.parentElement) {
    const style = getComputedStyle(el)
    if (Number(style.opacity) === 0 || style.display === 'none') throw Error('Hidden paint')
    if (el!==visual && (style.overflowX!=='visible' || style.overflowY!=='visible'))
      review.add('ancestor clip')
    if (style.clipPath!=='none' || style.maskImage!=='none') review.add('mask')
    if (['transform','scale','rotate','translate','filter','boxShadow','backgroundImage']
        .some(k=>style[k] && style[k]!=='none')) review.add('paint effect')
    for (const part of ['::before','::after']) {
      const pseudo=getComputedStyle(el,part)
      if (pseudo.display!=='none' && !['none','normal'].includes(pseudo.content))
        review.add('pseudo-element')
    }
    if (el===origin) break
  }
  // elementFromPoint tests actual routing, including pointer-events and
  // intercepting siblings. Additional points are fractions of the hit box.
  let hits=null, controls=null
  if (interaction) {
    const b=interaction.getBoundingClientRect()
    const dx=Math.min(.5/b.width,.5), dy=Math.min(.5/b.height,.5)
    const probes=[[.5,.5],[dx,.5],[1-dx,.5],[.5,dy],[.5,1-dy],...hitPoints]
    hits=probes.map(([u,v])=>{
      const target=document.elementFromPoint(b.left+u*b.width,b.top+v*b.height)
      if (!target) throw Error('Hit probe outside viewport')
      return Number(interaction.contains(target))
    })
    controls=[interaction.tabIndex,Number(interaction.matches(':disabled')),
      Number(interaction.getAttribute('aria-disabled')==='true'),Number(!!interaction.closest('[inert]'))]
  }
  return {
    review:[...review], hits, controls,
    layout: outer, interaction: interaction && rect(interaction), visual: box,
    center: [x+w/2,y+h/2], corners: radii.flat().map(v => v*scale),
    insets: [x-l,y-t,l+width-x-w,t+height-y-h],
    neighbors: neighbors.map(rect).flat(), layers: paints.map(rect).flat()
  }
}

// Only for isolated, solid-color UI samples. The caller supplies an aligned
// RGBA crop and known colors. Never sample user photos or infer their edges.
function outline({width,height,data},background,ink) {
  const rgb=v=>Array.isArray(v)&&v.length===3&&v.every(n=>Number.isFinite(n)&&n>=0&&n<=255)
  if (![width,height].every(n=>Number.isInteger(n)&&n>0) || data.length!==4*width*height ||
      !rgb(background) || !rgb(ink)) throw Error('Invalid solid UI sample')
  const d=ink.map((n,k)=>n-background[k])
  const norm=d.reduce((sum,n)=>sum+n*n,0)
  if (!norm) throw Error('Indistinguishable UI colors')
  const mask=new Uint8Array(width*height)
  for (let i=0;i<mask.length;i++) {
    const coverage=d.reduce((sum,n,k)=>sum+(data[4*i+k]-background[k])*n,0)/norm
    if (data[4*i+3]!==255 || d.some((n,k)=>
      Math.abs(data[4*i+k]-background[k]-n*Math.max(0,Math.min(1,coverage)))>2))
      throw Error('Non-uniform sample: isolate the target first')
    mask[i]=Number(coverage>=.5)
  }
  if (!mask.includes(1) || !mask.includes(0)) throw Error('Missing paint or surrounding margin')
  return {width,height,mask}
}

// Compare one stable unit at a time. An independent silhouette can establish
// equivalent clipping, but cannot waive geometry, duplicate layers or input.
function verify(original, skeleton, tolerance = 0.25) {
  if (!Number.isFinite(tolerance) || tolerance < 0) throw Error('Invalid tolerance')
  const failures = []
  const review = [...new Set([...original.review,...skeleton.review])]
  const aMask=original.outline, bMask=skeleton.outline
  const comparable=m=>m && m.mask instanceof Uint8Array && m.width*m.height===m.mask.length &&
    m.mask.includes(0) && m.mask.includes(1)
  const paired=comparable(aMask)&&comparable(bMask)
  if (paired && (aMask.width!==bMask.width || aMask.height!==bMask.height ||
      aMask.mask.some((bit,i)=>bit!==bMask.mask[i]))) failures.push({key:'outline'})
  for (const [key,size] of Object.entries({
    layout:4, interaction:4, visual:4, center:2, corners:8, insets:4, neighbors:0, layers:0
  })) {
    // A parent clip may move the radius off the leaf. Ask for outline
    // evidence before declaring the CSS difference a defect.
    if (key==='corners' && (paired || review.includes('ancestor clip') || review.includes('mask'))) continue
    const a=original[key], b=skeleton[key]
    if (key==='interaction' && a===null && b===null) continue
    const valid = v => Array.isArray(v) && v.every(Number.isFinite) &&
      (size ? v.length===size : v.length%4===0 && (key!=='layers'||v.length>0))
    if (!valid(a) || !valid(b) || a.length!==b.length ||
        a.some((v,i)=>Math.abs(v-b[i])>tolerance))
      failures.push({key,expected:a,actual:b})
  }
  if (original.interaction || skeleton.interaction) {
    for (const key of ['hits','controls']) {
      const a=original[key], b=skeleton[key]
      if (!Array.isArray(a)||!Array.isArray(b)||!a.length||a.length!==b.length||a.some((v,i)=>v!==b[i]))
        failures.push({key,expected:a,actual:b})
    }
    if (!original.hits?.includes(1)) review.push('no reachable original probe')
  }
  if (!failures.some(f=>f.key==='visual')) {
    const [,,w,h]=original.visual, [,,sw,sh]=skeleton.visual
    if (Math.min(w,h,sw,sh)<=0 || Math.abs(sw-w*sh/h)>tolerance || Math.abs(sh-h*sw/w)>tolerance)
      failures.push({key:'aspect',expected:w/h,actual:sw/sh})
  }
  if (failures.length) throw Object.assign(Error('Visual bounds mismatch '+JSON.stringify(failures)),
    {code:'MISMATCH',failures})
  if ((!paired && (review.length || aMask || bMask)) || review.includes('no reachable original probe'))
    throw Object.assign(Error('Independent evidence required: '+review.join(', ')),{code:'REVIEW_REQUIRED'})
}

// Report the next action to the agent. No file edits or model calls here.
// Keep the original and repair count across attempts for the same issue.
function assess({original,skeleton,restored,repairs=0}) {
  if (!Number.isInteger(repairs) || repairs<0) throw Error('Invalid repair count')
  const issues=[]
  for (const [phase,sample] of Object.entries({skeleton,restored})) {
    if (!original || !sample) {
      issues.push({phase,code:'REVIEW_REQUIRED',reason:'Missing capture'})
      continue
    }
    try { verify(original,sample) }
    catch (e) {
      if (!['REVIEW_REQUIRED','MISMATCH'].includes(e.code)) throw e
      issues.push({phase,code:e.code,reason:e.message})
    }
  }
  if (!issues.length) return {action:'pass',issues}
  if (repairs>=2) return {action:'stop',issues}
  return {action:issues.some(i=>i.code==='REVIEW_REQUIRED')?'review':'repair',issues}
}

module.exports = {capture,outline,verify,assess}
