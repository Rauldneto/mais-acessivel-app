#!/usr/bin/env python3
"""Coloca a extensão da pasta extensao-vendas/ dentro do app (index.html).

Atualiza duas coisas no index.html:
  - EXT_VER_VENDAS: a versão que o app considera a mais nova (vem do manifest.json).
    É com ela que o app avisa "Extensão desatualizada".
  - EXT_ZIP_VENDAS: o pacote que o botão Atualizar/Instalar grava na pasta C:\\MaisAcessivel.

Sem isso, a extensão muda de versão mas o app continua achando que a antiga é a mais nova
e não avisa ninguém para atualizar.

Roda sozinho pelo GitHub (workflow empacotar-extensao.yml) a cada mudança em extensao-vendas/.
À mão:  python3 testes/empacotar-extensao.py        (grava)
        python3 testes/empacotar-extensao.py --conferir   (só confere; sai com erro se estiver atrasado)
"""
import base64, io, json, os, re, sys, zipfile

RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
PASTA = os.path.join(RAIZ, 'extensao-vendas')
INDEX = os.path.join(RAIZ, 'index.html')
PREFIXO = 'mais-acessivel-vendas/'
IGNORAR = {'LEIA-ME.md'}
DATA_FIXA = (2020, 1, 1, 0, 0, 0)  # zip sempre igual se os arquivos não mudarem (sem commit à toa)


def montar_zip(PASTA):
    arquivos = []
    for base, pastas, nomes in os.walk(PASTA):
        pastas.sort()
        for n in sorted(nomes):
            if n in IGNORAR or n.startswith('.'):
                continue
            arquivos.append(os.path.relpath(os.path.join(base, n), PASTA).replace(os.sep, '/'))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        pastas_feitas = set()
        for rel in arquivos:
            partes = rel.split('/')[:-1]
            for i in range(len(partes) + 1):
                d = PREFIXO + '/'.join(partes[:i]) + ('/' if i else '')
                if d not in pastas_feitas:
                    pastas_feitas.add(d)
                    zi = zipfile.ZipInfo(d, DATA_FIXA)
                    zi.external_attr = 0o40755 << 16
                    z.writestr(zi, b'')
            zi = zipfile.ZipInfo(PREFIXO + rel, DATA_FIXA)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o644 << 16
            with open(os.path.join(PASTA, rel), 'rb') as f:
                z.writestr(zi, f.read())
    return buf.getvalue()


def trocar(texto, nome, valor):
    padrao = re.compile(r"^var " + nome + r"='[^'\n]*';", re.M)
    achou = padrao.findall(texto)
    if len(achou) != 1:
        sys.exit(f'❌ {nome} não encontrado (ou repetido) no index.html')
    novo = f"var {nome}='{valor}';"
    return padrao.sub(lambda m: novo, texto, count=1), achou[0] != novo


def mesmo_conteudo(texto, zip64):
    m = re.search(r"^var EXT_ZIP_VENDAS='data:application/zip;base64,([^'\n]*)';", texto, re.M)
    if not m:
        return False
    try:
        a = zipfile.ZipFile(io.BytesIO(base64.b64decode(m.group(1))))
        b = zipfile.ZipFile(io.BytesIO(base64.b64decode(zip64)))
        if sorted(a.namelist()) != sorted(b.namelist()):
            return False
        return all(a.read(n) == b.read(n) for n in a.namelist())
    except Exception:
        return False


def empacotar(pasta, index, conferir):
    versao = json.load(open(os.path.join(pasta, 'manifest.json'), encoding='utf-8'))['version']
    zip64 = base64.b64encode(montar_zip(pasta)).decode()
    texto = open(index, encoding='utf-8').read()
    texto, mudou_ver = trocar(texto, 'EXT_VER_VENDAS', versao)
    if mesmo_conteudo(texto, zip64):
        mudou_zip = False  # mesmos arquivos (o zip pode sair com bytes diferentes conforme a versão do zlib)
    else:
        texto, mudou_zip = trocar(texto, 'EXT_ZIP_VENDAS', 'data:application/zip;base64,' + zip64)
    nome = os.path.basename(index)
    if not (mudou_ver or mudou_zip):
        print(f'✅ {nome} já está com a extensão v{versao}.')
        return True
    if conferir:
        print(f'❌ {nome} está desatualizado em relação à extensão v{versao}. Rode: python3 testes/empacotar-extensao.py')
        return False
    open(index, 'w', encoding='utf-8').write(texto)
    print(f'✅ {nome} atualizado com a extensão v{versao}' + (' (só os arquivos mudaram)' if not mudou_ver else '') + '.')
    return True


def main():
    conferir = '--conferir' in sys.argv
    ok = empacotar(PASTA, INDEX, conferir)
    # canal "só o seu": a versão pendente do app embute a extensão pendente
    teste, pasta_t = os.path.join(RAIZ, 'index-teste.html'), os.path.join(RAIZ, 'extensao-vendas-teste')
    if os.path.exists(teste):
        ok = empacotar(pasta_t if os.path.isdir(pasta_t) else PASTA, teste, conferir) and ok
    if not ok:
        sys.exit(1)


if __name__ == '__main__':
    main()
