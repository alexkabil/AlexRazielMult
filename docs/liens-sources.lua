-- Filtre pandoc : transforme les liens vers le code (« ../chemin#L12 » ou
-- « ../chemin#L12-L20 », la convention de GitHub) en liens vers les pages
-- sources numérotées générées par build.mjs (« src/chemin.html#L-12-20 »).
-- Les autres liens ne sont pas touchés.

function Link(el)
  local path, a, b = el.target:match('^%.%./([^#]+)#L(%d+)%-L(%d+)$')
  if not path then path, a = el.target:match('^%.%./([^#]+)#L(%d+)$') end
  if not path then path = el.target:match('^%.%./([^#]+)$') end
  if not path then return nil end

  local href = 'src/' .. (path:gsub('/', '_')) .. '.html'
  if a then href = href .. '#L-' .. a end
  if b then href = href .. '-' .. b end
  el.target = href
  el.classes:insert('src')
  return el
end
