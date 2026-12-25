// Each window observes the providers' public request intervals. The server has
// its own limits for requests that cannot be made by the browser.
const intervals = { dblp: 500, crossref: 334, arxiv: 3000, datacite: 250, semantic_scholar: 1000, openreview: 250, doi: 250, acl: 250 }
const queues = new Map()
const nextStart = new Map()

function limited(source, task) {
    const previous = queues.get(source) || Promise.resolve()
    const result = previous.catch(() => { }).then(async () => {
        const wait = Math.max(0, (nextStart.get(source) || 0) - Date.now())
        if (wait) await new Promise(resolve => setTimeout(resolve, wait))
        nextStart.set(source, Date.now() + intervals[source])
        return task()
    })
    queues.set(source, result)
    return result
}

const doiValue = value => String(value || '').trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '')
const isDoi = value => /^10\.\d{4,9}\/[^\s?#]+$/i.test(value)
const text = value => String(value || '').replace(/\s+/g, ' ').trim()
const authors = values => (values || []).map((a, index) => ({
    first: a.given || a.name || '', last: a.family || '', sequence: index ? 'additional' : 'first'
}))
const paper = (source, fields) => ({
    title: '', DOI: '', authors: [], year: '', abstract: '', publisher: '',
    containerTitle: '', url: '', bibtex: '', source, from: source, ...fields
})
const cleanTitle = value => {
    const element = document.createElement('textarea')
    element.innerHTML = String(value || '')
    return text(element.value.replace(/<[^>]*>/g, ''))
}
const get = (axios, source, url, config = {}) => limited(source, () => axios.get(url, { timeout: 10000, ...config }))
const expectArray = value => { if (!Array.isArray(value)) throw new Error('Unexpected provider response'); return value }

async function dblp(title, axios) {
    const { data } = await get(axios, 'dblp', 'https://api.dblp.org/v1/search/publ/api',
        { params: { q: title, format: 'json', h: 5, app: 'Fabulous_1.0' } })
    if (!data?.result?.hits) throw new Error('Unexpected DBLP response')
    const raw = data.result.hits.hit || []
    return (Array.isArray(raw) ? raw : [raw]).map(({ info: i }) => {
        let people = i.authors?.author || []
        if (!Array.isArray(people)) people = [people]
        let links = i.ee || []
        if (!Array.isArray(links)) links = [links]
        const aclUrl = links.find(link => {
            try { const u = new URL(link); return u.protocol === 'https:' && ['aclanthology.org', 'www.aclanthology.org'].includes(u.hostname) } catch { return false }
        }) || ''
        return paper('DBLP', {
            title: cleanTitle(i.title).replace(/\.$/, ''), DOI: doiValue(i.doi),
            authors: authors(people.map(a => ({ name: typeof a === 'string' ? a : a.text }))),
            year: String(i.year || ''), containerTitle: i.venue || '', url: i.url || '', dblpKey: i.key || '',
            aclUrl, publicationType: i.type || ''
        })
    })
}

async function crossref(title, axios) {
    const doi = doiValue(title)
    const exact = isDoi(doi)
    const url = 'https://api.crossref.org/works' + (exact ? '/' + encodeURIComponent(doi) : '')
    const { data } = await get(axios, 'crossref', url, { params: exact ? {} : { 'query.title': title, rows: 5 } })
    if (!data?.message || (!exact && !Array.isArray(data.message.items))) throw new Error('Unexpected Crossref response')
    return (exact ? [data.message] : data.message.items).map(i => paper('CrossRef', {
        title: cleanTitle(i.title?.[0]), DOI: doiValue(i.DOI), authors: authors(i.author),
        year: String(i.published?.['date-parts']?.[0]?.[0] || i.issued?.['date-parts']?.[0]?.[0] || ''),
        abstract: text((i.abstract || '').replace(/<[^>]*>/g, '')), publisher: i.publisher || '',
        containerTitle: i['container-title']?.[0] || '', ISSN: i.ISSN?.[0] || '', url: i.URL || '',
        publicationType: i.type || '', versionType: i.type === 'posted-content' ? 'preprint' : ''
    }))
}

async function arxiv(title, axios) {
    const id = title.match(/^(?:arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)$/i)?.[1]
    const params = id ? { id_list: id } : { search_query: `ti:"${title.replace(/"/g, '')}"`, max_results: 5 }
    const { data } = await get(axios, 'arxiv', 'https://export.arxiv.org/api/query', { params, responseType: 'text' })
    if (typeof data !== 'string') throw new Error('Unexpected arXiv response')
    const doc = new DOMParser().parseFromString(data, 'application/xml')
    if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'feed') throw new Error('Invalid arXiv XML')
    const ns = 'http://www.w3.org/2005/Atom'
    const getText = (node, name, namespace = ns) => text(node.getElementsByTagNameNS(namespace, name)[0]?.textContent)
    return Array.from(doc.getElementsByTagNameNS(ns, 'entry')).map(i => {
        const url = getText(i, 'id')
        const published = getText(i, 'published')
        const links = Array.from(i.getElementsByTagNameNS(ns, 'link'))
        return paper('arXiv', {
            title: getText(i, 'title'), abstract: getText(i, 'summary'),
            DOI: doiValue(getText(i, 'doi', 'http://arxiv.org/schemas/atom')),
            authors: authors(Array.from(i.getElementsByTagNameNS(ns, 'author')).map(a => ({ name: getText(a, 'name') }))),
            year: published.slice(0, 4), createDate: published, url, arxivId: url.split('/abs/')[1] || '',
            versionType: 'preprint', pdfUrl: links.find(a => a.getAttribute('title') === 'pdf')?.getAttribute('href') || '',
            categories: Array.from(i.getElementsByTagNameNS(ns, 'category')).map(a => a.getAttribute('term'))
        })
    })
}

async function datacite(title, axios) {
    const { data } = await get(axios, 'datacite', 'https://api.datacite.org/dois',
        { params: { query: `titles.title:"${title.replace(/"/g, '')}"`, 'page[size]': 5 } })
    return expectArray(data?.data).map(({ attributes: i }) => paper('Data Cite', {
        title: cleanTitle(i.titles?.[0]?.title), DOI: doiValue(i.doi), year: String(i.publicationYear || ''),
        publisher: i.publisher || '', abstract: i.descriptions?.[0]?.description || '', url: i.url || '',
        authors: authors((i.creators || []).map(a => ({ given: a.givenName || a.name, family: a.familyName })))
    }))
}

async function semanticScholar(title, axios) {
    const { data } = await get(axios, 'semantic_scholar', 'https://api.semanticscholar.org/graph/v1/paper/search',
        { params: { query: title, limit: 5, fields: 'title,url,abstract,authors,year,venue,fieldsOfStudy,citationCount,externalIds,openAccessPdf' } })
    return expectArray(data?.data).map(i => paper('Semantic Scholar', {
        title: cleanTitle(i.title), DOI: doiValue(i.externalIds?.DOI),
        authors: authors(i.authors), year: String(i.year || ''), abstract: i.abstract || '', containerTitle: i.venue || '',
        url: i.url || '', fieldsOfStudy: i.fieldsOfStudy || [], citationCount: i.citationCount,
        externalIds: i.externalIds || {}, pdfUrl: i.openAccessPdf?.url || ''
    }))
}

async function openreview(title, axios) {
    const { data } = await get(axios, 'openreview', 'https://api2.openreview.net/notes/search',
        { params: { term: title, content: 'title', limit: 5 } })
    return expectArray(data?.notes).map(i => {
        const value = name => typeof i.content?.[name] === 'object' ? i.content[name]?.value : i.content?.[name]
        const date = i.pdate || i.cdate
        return paper('OpenReview', {
            title: text(value('title')), abstract: text(value('abstract')),
            authors: authors((value('authors') || []).map(name => ({ name }))), year: date ? String(new Date(date).getUTCFullYear()) : '',
            url: 'https://openreview.net/forum?id=' + encodeURIComponent(i.forum || i.id || ''),
            containerTitle: value('venue') || '', versionType: 'unknown', openReviewId: i.id || ''
        })
    })
}

const providers = { dblp, crossref, arxiv, datacite, semantic_scholar: semanticScholar, openreview }
export async function searchDirect(title, axios, optional = []) {
    const names = ['dblp', 'crossref', 'arxiv', 'datacite', ...optional.filter(name => name in providers)]
    const responses = await Promise.allSettled(names.map(name => providers[name](title, axios)))
    return {
        groups: responses.filter(r => r.status === 'fulfilled').map(r => r.value),
        failed: names.filter((_, index) => responses[index].status === 'rejected')
    }
}

export async function searchPapers(title, axios, { baseURL, optional = [], openalexBackend = false } = {}) {
    const { groups, failed } = await searchDirect(title, axios, optional)
    const fallback = [...failed]
    if (openalexBackend) fallback.push('openalex')
    if (fallback.length) {
        try {
            const response = await axios.get('/paper-search', {
                baseURL, timeout: 30000,
                params: { query: title, sources: fallback.join(',') }
            })
            if (response.data.status !== 'success' || !Array.isArray(response.data.data)) throw new Error('Paper search failed')
            groups.push(response.data.data)
        } catch (error) {
            if (!groups.length) throw error
            console.warn('Some paper sources are unavailable', error)
        }
    }
    return mergePapers(groups)
}

const normalized = value => text(value).normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
export function mergePapers(groups) {
    const results = []
    for (const item of groups.flat()) {
        if (!item?.title) continue
        const match = results.find(other => {
            if ((other.versionType === 'preprint') !== (item.versionType === 'preprint')) return false
            const a = doiValue(other.DOI).toLowerCase(), b = doiValue(item.DOI).toLowerCase()
            if (a && b) return a === b
            return normalized(other.title) === normalized(item.title) && (!other.year || !item.year || other.year === item.year)
        })
        if (!match) results.push({ ...item })
        else for (const [key, value] of Object.entries(item)) {
            if ((!match[key] || (Array.isArray(match[key]) && !match[key].length)) && value) match[key] = value
        }
    }
    return results
}

export async function directBibtex(item, axios) {
    const endpoints = []
    try {
        const url = new URL(item.aclUrl)
        const id = url.pathname.replace(/^\/+|\/+$/g, '')
        if (url.protocol === 'https:' && ['aclanthology.org', 'www.aclanthology.org'].includes(url.hostname) && /^[a-z0-9.-]+$/i.test(id))
            endpoints.push(['acl', `https://aclanthology.org/${id}.bib`, {}])
    } catch { /* No ACL URL. */ }
    const key = String(item.dblpKey || '')
    if (/^[a-z0-9_./-]+$/i.test(key) && !key.includes('..'))
        endpoints.push(['dblp', `https://api.dblp.org/v1/rec/${key}.bib`, { params: { app: 'Fabulous_1.0' } }])
    const doi = doiValue(item.DOI)
    if (isDoi(doi)) endpoints.push(['doi', `https://doi.org/${encodeURIComponent(doi)}`, { headers: { Accept: 'application/x-bibtex' } }])
    for (const [source, url, config] of endpoints) {
        try {
            const { data } = await get(axios, source, url, { ...config, responseType: 'text' })
            if (typeof data === 'string' && /^\s*@\w+\s*[{(]/i.test(data) && !/<html/i.test(data)) return data
        } catch { /* The browser may be blocked by CORS, rate limits, or the network. */ }
    }
    return ''
}

export async function directCsl(doi, axios) {
    const value = doiValue(doi)
    if (!isDoi(value)) return null
    const { data } = await get(axios, 'doi', `https://doi.org/${encodeURIComponent(value)}`,
        { headers: { Accept: 'application/vnd.citationstyles.csl+json' } })
    return data && typeof data === 'object' && (data.title || data.DOI) ? data : null
}
