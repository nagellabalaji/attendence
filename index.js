const recipeContainer = document.getElementById("recipe-container");

getAllRecipes();

async function getAllRecipes() {
    try {
        const response = await fetch("https://dummyjson.com/recipes");
        const data = await response.json();

        displayRecipes(data.recipes);

    } catch (error) {
        console.log(error);
    }
}

async function searchRecipe() {

    const searchValue = document
        .getElementById("search-input")
        .value
        .trim();

    try {

        const response = await fetch(
            `https://dummyjson.com/recipes/search?q=${searchValue}`
        );

        const data = await response.json();

        displayRecipes(data.recipes);

    } catch (error) {
        console.log(error);
    }
}

function displayRecipes(recipes) {

    recipeContainer.innerHTML = "";

    if (recipes.length === 0) {
        recipeContainer.innerHTML = "<h2>No recipes found.</h2>";
        return;
    }

    recipes.forEach(recipe => {

        recipeContainer.innerHTML += `
            <div class="recipe-card">
                <img src="${recipe.image}" width="200">
                <h3>${recipe.name}</h3>
                <p><b>Cuisine:</b> ${recipe.cuisine}</p>
                <p><b>Rating:</b> ⭐ ${recipe.rating}</p>
                <p><b>Difficulty:</b> ${recipe.difficulty}</p>
            </div>
        `;

    });
}

document.getElementById("search-input").addEventListener("keydown", function(event) {
    if (event.key === "Enter") {
        searchRecipe();
    }
});
