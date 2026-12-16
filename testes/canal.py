#!/usr/bin/env python3
"""Canal "só o seu" (versão pendente do Raul) × "todos".

Arquivos da versão pendente (só existem enquanto há mudança esperando):
  index-teste.html         app que abre SÓ no computador do admin (mesmo endereço; ver carregador no topo do index.html)
  extensao-vendas-teste/   extensão pendente (o app pendente embute esta; a dos colaboradores segue a extensao-vendas/)
  canal-teste.json         commit-base (para juntar com o que mudou no app de todos enquanto isso)

Uso (sempre na raiz do repositório, com histórico suficiente: git fetch --depth=200 origin main):
  python3 testes/canal.py status
  python3 testes/canal.py iniciar        # cria a versão pendente (cópia do app de todos) — se já existe, só sincroniza
  python3 testes/canal.py sincronizar    # traz para a versão pendente o que mudou no app de todos (rotinas etc.)
  python3 testes/canal.py publicar       # "alterar todos": junta a pendente no app de todos e apaga a pendente
  python3 testes/canal.py descartar      # joga fora a versão pendente
Depois de qualquer um: rodar testes/empacotar-extensao.py e fazer commit/push.
"""
import json, os, shutil, subprocess, sys, tempfile

RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
APP, TESTE, CFG = 'index.html', 'index-teste.html', 'canal-teste.json'
EXT, EXT_T = 'extensao-vendas', 'extensao-vendas-teste'
MARCA = '<!-- MA_VERSAO_TESTE: versão pendente, só abre no computador do admin. Não editar à mão fora do canal. -->\n'


def p(*a): return os.path.join(RAIZ, *a)
def ler(c):
    with open(p(c), encoding='utf-8') as f: return f.read()
def gravar(c, t):
    os.makedirs(os.path.dirname(p(c)), exist_ok=True)
    with open(p(c), 'w', encoding='utf-8', newline='') as f: f.write(t)
def git(*a, ok=False):
    r = subprocess.run(['git', *a], cwd=RAIZ, capture_output=True)
    if r.returncode and not ok: sys.exit('❌ git ' + ' '.join(a) + ': ' + r.stderr.decode(errors='replace'))
    return r
def head(): return git('rev-parse', 'HEAD').stdout.decode().strip()
def no_commit(commit, caminho):
    r = git('show', f'{commit}:{caminho}', ok=True)
    if r.returncode:
        if b'does not exist' in r.stderr or b'exists on disk' in r.stderr: return None
        sys.exit(f'❌ Não achei o commit-base {commit[:8]} (busque mais histórico: git fetch --depth=500 origin main).')
    return r.stdout.decode('utf-8')
def tira_marca(t): return t.replace(MARCA, '', 1)
def poe_marca(t): return MARCA + tira_marca(t)
def existe(): return os.path.exists(p(TESTE))


def juntar(base, nosso, deles):
    """3 vias: base = como era quando a pendente nasceu; nosso = alvo; deles = o outro lado. None = sem arquivo."""
    if nosso == deles: return nosso, False
    if base == nosso: return deles, False
    if base == deles: return nosso, False
    with tempfile.TemporaryDirectory() as d:
        fs = []
        for n, t in (('nosso', nosso or ''), ('base', base or ''), ('deles', deles or '')):
            fs.append(os.path.join(d, n))
            with open(fs[-1], 'w', encoding='utf-8', newline='') as f: f.write(t)
        r = subprocess.run(['git', 'merge-file', '-p', '-L', 'atual', '-L', 'base', '-L', 'pendente', *fs], capture_output=True)
        return r.stdout.decode('utf-8'), r.returncode != 0


def arquivos_ext(pasta):
    out = set()
    if not os.path.isdir(p(pasta)): return out
    for b, _, ns in os.walk(p(pasta)):
        for n in ns: out.add(os.path.relpath(os.path.join(b, n), p(pasta)).replace(os.sep, '/'))
    return out


def eh_texto(rel): return not rel.lower().endswith(('.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.zip'))


def ler_bin(c):
    with open(p(c), 'rb') as f: return f.read()


def sincronizar(silencioso=False):
    """Leva para a pendente o que mudou no app/extensão de todos desde a base."""
    cfg = json.loads(ler(CFG)); base = cfg['base']; conflitos = []
    # app
    novo, c = juntar(no_commit(base, APP), tira_marca(ler(TESTE)), ler(APP))
    if c: conflitos.append(APP)
    else: gravar(TESTE, poe_marca(novo))
    # extensão
    for rel in sorted(arquivos_ext(EXT) | arquivos_ext(EXT_T)):
        a, t = f'{EXT}/{rel}', f'{EXT_T}/{rel}'
        if not eh_texto(rel):
            if os.path.exists(p(a)) and not os.path.exists(p(t)) and no_commit(base, a) is None:
                os.makedirs(os.path.dirname(p(t)), exist_ok=True); shutil.copyfile(p(a), p(t))
            continue
        b = no_commit(base, a)
        at = ler(a) if os.path.exists(p(a)) else None
        te = ler(t) if os.path.exists(p(t)) else None
        r, c = juntar(b, te, at)
        if c: conflitos.append(a); continue
        if r is None:
            if os.path.exists(p(t)): os.remove(p(t))
        elif r != te: gravar(t, r)
    if conflitos:
        sys.exit('❌ Conflito ao trazer as mudanças de todos para a sua versão em: ' + ', '.join(conflitos) +
                 '. Nada foi trocado nesses arquivos; resolva à mão.')
    cfg['base'] = head(); gravar(CFG, json.dumps(cfg, indent=2) + '\n')
    if not silencioso: print('✅ Sua versão está com tudo o que mudou no app de todos.')


def iniciar():
    if existe():
        sincronizar(True); print('✅ Já existe versão pendente (sincronizada). Faça as mudanças em index-teste.html / extensao-vendas-teste/.'); return
    gravar(TESTE, poe_marca(ler(APP)))
    if os.path.exists(p(EXT_T)): shutil.rmtree(p(EXT_T))
    shutil.copytree(p(EXT), p(EXT_T))
    gravar(CFG, json.dumps({'base': head(), 'criado': subprocess.run(['date', '-Iseconds'], capture_output=True).stdout.decode().strip()}, indent=2) + '\n')
    print('✅ Versão pendente criada. Mude index-teste.html / extensao-vendas-teste/ (o app de todos fica como está).')


def publicar():
    if not existe(): sys.exit('Nada pendente para publicar.')
    sincronizar(True)  # agora a pendente = app de todos + mudanças do Raul
    gravar(APP, tira_marca(ler(TESTE)))
    for rel in arquivos_ext(EXT) - arquivos_ext(EXT_T): os.remove(p(EXT, rel))
    for rel in arquivos_ext(EXT_T):
        os.makedirs(os.path.dirname(p(EXT, rel)), exist_ok=True); shutil.copyfile(p(EXT_T, rel), p(EXT, rel))
    descartar(True)
    print('✅ Publicado para todos.')


def descartar(silencioso=False):
    for c in (TESTE, CFG):
        if os.path.exists(p(c)): os.remove(p(c))
    if os.path.exists(p(EXT_T)): shutil.rmtree(p(EXT_T))
    if not silencioso: print('🗑️ Versão pendente descartada.')


def status():
    if not existe(): print('Nenhuma mudança pendente: todos estão na mesma versão.'); return
    cfg = json.loads(ler(CFG))
    def ver(pasta):
        try: return json.load(open(p(pasta, 'manifest.json'), encoding='utf-8'))['version']
        except Exception: return '?'
    print(f"🧪 Há versão pendente (só do Raul) desde {cfg.get('criado','?')}. Extensão: todos {ver(EXT)} · Raul {ver(EXT_T)}.")


if __name__ == '__main__':
    cmd = (sys.argv[1:] or ['status'])[0]
    {'status': status, 'iniciar': iniciar, 'sincronizar': sincronizar, 'publicar': publicar, 'descartar': descartar}.get(cmd, lambda: sys.exit(__doc__))()
