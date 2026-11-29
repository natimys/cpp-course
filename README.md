# Курс C++

[Открыть курс](https://natimys.github.io/cpp-course/) · [Исходная Wiki](https://github.com/natimys/cpp-course/wiki)

Сайт собран на Astro и Starlight. Материалы курса находятся в `src/content/docs/`, порядок разделов — в `astro.config.mjs`. Исходные скрипты установки находятся в `scripts/`.

## Локальная разработка

Требуется Node.js 24 и npm:

```sh
npm ci
npm run dev
```

Проверить сборку и ссылки:

```sh
npm run build
node --test tests/test_clangd_preparation.mjs tests/test_compiler_preparation.mjs
python3 -m unittest discover -s tests -v
```

Перед `npm run dev` и `npm run build` автоматически подготавливаются закреплённые версии clangd, заголовков и компилятора Clang в `public/lsp/` и `public/cpp-compiler/toolchain/`. Хеши исходных данных проверяются; генерируемые файлы не хранятся в Git. Для первой загрузки и восстановления повреждённых файлов нужен доступ к сети. Загрузка пользовательского кода на эти источники не требуется: готовый сайт отдаёт исполняемые файлы со своего домена. Ссылки на опубликованные файлы WasmBolt не являются неизменяемыми: при изменении upstream закреплённые хеши нужно обновлять осознанно.

## Компонент компилятора

`src/components/Compiler.astro` встраивает Monaco, браузерный clangd и компилятор C++20. Пример использования в MDX (путь импорта зависит от расположения файла):

```mdx
import Compiler from '../../components/Compiler.astro';

<Compiler initialCode={'#include <iostream>\n\nint main() {\n    std::cout << "Hello!\\n";\n}'} />
```

`initialCode` задаёт исходный текст редактора. Ввод для `std::cin` задаётся до запуска; вывод и ошибки компиляции отображаются в результате.

Worker и runtime clangd находятся в `public/lsp/` и при сборке попадают на сайт под его base path. Для clangd нужны WebAssembly threads и cross-origin isolation (на GitHub Pages её обеспечивает service worker). Заголовки clangd соответствуют Emscripten и могут отличаться от заголовков отдельного компилятора. Исходный код компилируется в браузере и не отправляется на сервер курса. Подробности об источниках и лицензиях — в `public/lsp/README.md`.

После изменений в ветке `main` GitHub Actions автоматически собирает и публикует сайт на GitHub Pages. Wiki остаётся отдельным архивом: дальнейшие изменения нужно вносить в `src/content/docs/`.
