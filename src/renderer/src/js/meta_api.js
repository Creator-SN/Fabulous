
import { Cite } from '@citation-js/core'
import '@citation-js/plugin-bibtex'
import { directBibtex, directCsl, searchPapers } from './paper_search'

export class META_API {

    static async search(title, axios) {
        const optional = []
        if (import.meta.env.VITE_PAPER_SEMANTIC_SCHOLAR_ENABLED === 'true') optional.push('semantic_scholar')
        if (import.meta.env.VITE_PAPER_OPENREVIEW_ENABLED === 'true') optional.push('openreview')
        const result = await searchPapers(title, axios, { baseURL: import.meta.env.VITE_API_BASE_URL, optional,
            openalexBackend: import.meta.env.VITE_PAPER_OPENALEX_BACKEND_ENABLED === 'true' })
        return result.sort((a, b) => Number(META_API.titleSimilar(b.title, title)) - Number(META_API.titleSimilar(a.title, title)))
    }

    static async getBibtex(item, axios) {
        const direct = await directBibtex(item, axios)
        if (direct) return direct
        try {
            const response = await axios.post('/paper-search/bibtex', { DOI: item.DOI, dblpKey: item.dblpKey, aclUrl: item.aclUrl }, { baseURL: import.meta.env.VITE_API_BASE_URL, timeout: 30000 })
            if (response.data.status === 'success' && response.data.data) return response.data.data
        } catch (error) {
            console.warn('Remote BibTeX lookup failed', error)
        }
        let csl = null
        if (item.DOI) {
            try {
                csl = await directCsl(item.DOI, axios)
            } catch (error) {
                console.warn('Direct DOI CSL lookup failed', error)
            }
            if (!csl) {
                try {
                    const cslResponse = await axios.get('/paper-search/csl', { baseURL: import.meta.env.VITE_API_BASE_URL, timeout: 30000, params: { doi: item.DOI } })
                    if (cslResponse.data.status === 'success') csl = cslResponse.data.data
                } catch (error) {
                    console.warn('DOI CSL lookup failed', error)
                }
            }
        }
        if (!csl && item.title) {
            csl = {
                id: item.DOI || item.dblpKey || 'fabulous',
                type: 'article',
                title: item.title,
                DOI: item.DOI || undefined,
                URL: item.url || undefined,
                publisher: item.publisher || undefined,
                'container-title': item.containerTitle || undefined,
                author: (item.authors || []).map(author => author.last ? { given: author.first, family: author.last } : { literal: author.first }),
                issued: /^\d{4}$/.test(item.year) ? { 'date-parts': [[Number(item.year)]] } : undefined
            }
        }
        return csl ? new Cite(csl).format('bibtex') : ''
    }

    static titleSimilar(s, t, f) {
        if (!s || !t) {
            return 0
        }
        var l = s.length > t.length ? s.length : t.length
        var n = s.length
        var m = t.length
        var d = []
        f = f || 3
        var min = function (a, b, c) {
            return a < b ? (a < c ? a : c) : (b < c ? b : c)
        }
        var i, j, si, tj, cost
        if (n === 0) return m
        if (m === 0) return n
        for (i = 0; i <= n; i++) {
            d[i] = []
            d[i][0] = i
        }
        for (j = 0; j <= m; j++) {
            d[0][j] = j
        }
        for (i = 1; i <= n; i++) {
            si = s.charAt(i - 1)
            for (j = 1; j <= m; j++) {
                tj = t.charAt(j - 1)
                if (si === tj) {
                    cost = 0
                } else {
                    cost = 1
                }
                d[i][j] = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
            }
        }
        let res = (1 - d[n][m] / l)
        return res.toFixed(f)
    }
}
